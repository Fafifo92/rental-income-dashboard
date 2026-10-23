# Technical Architecture

## 1. System Overview
Built with **Astro (SSR)** for performance and SEO, with **React** for complex interactive modules like data ingestion and dashboard visualization.

## 2. Database Schema (Supabase/PostgreSQL)

### `profiles`
- `id`: UUID (FK to auth.users)
- `full_name`: Text
- `role`: enum ('admin', 'owner')

### `properties`
- `id`: UUID (Primary Key)
- `owner_id`: UUID (FK to profiles)
- `name`: Text
- `address`: Text
- `base_currency`: Text (e.g., 'COP')
- `archived_at`: Date nullable — primer día en que la propiedad **ya no se administra** (migration_060). No se borra nada: sus reservas y gastos siguen en los informes de sus fechas. Desde esa fecha deja de sumar noches disponibles (ocupación/RevPAR), sale de los formularios de registros nuevos, de los repartos de facturas de servicios, de las alertas operativas y de los calendarios de ocupación posteriores. En /properties aparece al final, en «Ya no se administran», y se puede reactivar.

### `listings`
- `id`: UUID
- `property_id`: UUID (FK to properties)
- `external_name`: Text (Name as it appears in Airbnb/Other sources)

### `bookings`
- `id`: UUID
- `listing_id`: UUID (FK to listings)
- `confirmation_code`: Text (Unique)
- `guest_name`: Text
- `start_date`: Date
- `end_date`: Date
- `num_nights`: Integer
- `total_revenue`: Numeric(12,2)
- `raw_data`: JSONB
- `security_deposit`: Numeric(14,2) — depósito cobrado al huésped
- `deposit_bank_account_id`: UUID nullable — cuenta real donde está el dinero retenido
- `deposit_status`: enum (`none | received | partial_return | returned | applied_to_damage | mixed`) — **derivado** vía trigger desde `booking_deposit_applications`
- `deposit_returned_amount`, `deposit_return_date`: legacy, sincronizados por el trigger

### `booking_deposit_applications` — Ciclo de vida del depósito
Cada uso del depósito genera una fila aquí. La tabla es la fuente de verdad y un trigger recalcula `bookings.deposit_status`.
- `id`: UUID
- `owner_id`: UUID
- `booking_id`: UUID (FK to bookings)
- `expense_id`: UUID nullable (FK to expenses — para `applied_to_damage`)
- `kind`: enum (`applied_to_damage | surplus_to_income | returned_to_guest`)
- `amount`: Numeric(14,2) > 0
- `applied_date`: Date
- `notes`: Text nullable

**Saldo disponible** = `security_deposit − Σ amounts`. Cuando se aplica a un daño, el monto sale (conceptualmente) de la cuenta real donde se guardó el depósito y paga parte del expense. El excedente se puede convertir a ingreso (crea `booking_adjustment` extra_income, sí afecta P&L).

La vista "Depósitos de huéspedes" en `BankAccountsClient` es un **ledger virtual** — agrega `deposit_available` por reserva sin contar como cuenta bancaria real.

### `expenses`
- `id`: UUID
- `property_id`: UUID (FK to properties)
- `category`: Text (Cleaning, Utilities, etc.)
- `type`: enum ('fixed', 'variable')
- `amount`: Numeric(12,2)
- `date`: Date
- `status`: enum ('pending', 'paid', 'partial')

### `vendors`
- `id`: UUID
- `owner_id`: UUID (FK to profiles)
- `name`: Text
- `kind`: enum ('insurance', 'service', 'supplier', ...)
- Vendors con `kind='insurance'` pueden estar asociados a una bolsa de créditos.

### `vendor_properties`
- `vendor_id`: UUID (FK to vendors)
- `property_id`: UUID (FK to properties)
- `reference_code`: Text nullable — n° de contrato / referencia de pago del servicio para esa propiedad (migration_059). Se muestra en la tarjeta de la propiedad y en la matriz de pagos de /vendors.
- Propiedades cubiertas por el vendor. Los servicios públicos (`vendors.kind = 'utility'`: una fila por empresa — luz, agua, gas, internet) se configuran aquí. Para bolsas con `vendor_id`, esta tabla define el alcance de consumo.

### `credit_pools` — Bolsas de créditos prepagadas
- `id`: UUID
- `owner_id`: UUID (FK to profiles)
- `vendor_id`: UUID nullable (FK to vendors — null para bolsas manuales sin proveedor)
- `name`: Text (ej. "Colasistencia Q1-2026")
- `credits_total`: Numeric — créditos comprados en esta recarga
- `credits_used`: Numeric — créditos consumidos acumulados
- `total_price`: Numeric — precio pagado por esta tanda
- `consumption_rule`: enum (`per_person_per_night`, `per_person_per_booking`, `per_booking`)
- `credits_per_unit`: Numeric — créditos que consume 1 unidad según la regla
- `child_weight`: Numeric (0–1) — fracción de persona que cuenta un niño
- `activated_at`: Date — desde cuándo aplica la bolsa (≤ booking.start_date para consumir)
- `expires_at`: Date nullable
- `status`: enum (`active`, `archived`)
- `expense_id`: UUID nullable (FK to expenses — liga la bolsa al gasto de compra)

> **Modelo FIFO por recarga**: cada pago al vendor de seguros crea una nueva fila en `credit_pools`. NO se promedia el precio entre recargas. El consumo elige la bolsa más antigua activa primero.

### `credit_pool_properties`
- `pool_id`: UUID (FK to credit_pools)
- `property_id`: UUID (FK to properties)
- Solo se usa cuando la bolsa **no tiene** `vendor_id`. Si tiene vendor, la cobertura se hereda de `vendor_properties`. Una sola fuente por bolsa (dos orígenes según el caso).

### `credit_pool_consumptions`
- `id`: UUID
- `pool_id`: UUID (FK to credit_pools)
- `booking_id`: UUID (FK to bookings)
- `credits_used`: Numeric — créditos descontados de esta bolsa
- `unit_price_snapshot`: Numeric — `total_price / credits_total` al momento del consumo (congela el precio histórico)
- `occurred_at`: Timestamptz
- `notes`: Text nullable (ej. "Split FIFO — excedente de pool anterior")

> **RLS**: todas las tablas de bolsas usan `owner_id = auth.uid()` o un `EXISTS` join hasta llegar al `owner_id`.

## 3. Data Flow (ETL) — importador Airbnb (`src/services/etl.ts`)

El importador detecta la plantilla por los encabezados (CSV o XLSX; el XLSX puede traer filas de totales encima del encabezado real):

| Plantilla | Cómo se exporta | Filas |
|---|---|---|
| **Reservaciones** (antigua) | Airbnb → Reservaciones → Exportar | Una por reserva: Estado, adultos/niños, fechas, Ingresos |
| **Historial de transacciones** (nueva, 2026) | Airbnb → Ganancias → Historial de transacciones → Exportar CSV | Intercaladas: `Payout` seguido de sus líneas (`Reservación`, `Pago de la resolución`, `Ajuste de la resolución`, `Varios tipos de crédito`) |

### Mapeo del historial de transacciones
| Columna Airbnb | Destino |
|---|---|
| Código de confirmación | `bookings.confirmation_code` (normalizado: sin espacios, mayúsculas) |
| Fecha de inicio / finalización / Noches / Huésped / Anuncio | fechas, `num_nights`, `guest_name`, listing |
| Fecha de la reservación | `booked_at` |
| Σ Monto de las filas `Reservación` + `Ajuste` | `total_revenue` = `gross_revenue` (neto al anfitrión, igual que «Ingresos» del formato antiguo) |
| Ingresos brutos, Tarifa por servicio, Tarifa de limpieza, Tarifa por mascotas, Impuestos | `raw_data.airbnb` (detalle visible en la reserva); impuestos → `taxes_withheld` |
| Payout: Llega en esta fecha + cuenta («Savings 7840») | un `booking_payments` por payout ya llegado, en la cuenta vinculada por los 4 dígitos; resumen en `net_payout`, `payout_date`, `payout_bank_account_id` |
| Payout en USD | pago por el equivalente COP + TRM implícita en `exchange_rate` y en la nota del pago |
| Pago de la resolución | `booking_adjustments` (`damage_charge` = cobro al huésped, `platform_refund` = AirCover) |
| Varios tipos de crédito | no se importa (no tiene reserva) |

**No trae** Estado (se deriva: neto < 1 → Cancelada, check-out ≤ hoy → Completada, check-in ≤ hoy → En curso), adultos/niños (se pueden escribir en la vista previa) ni reservas futuras sin pagar (Airbnb las lista al pagarlas, 24 h tras el check-in).

### Idempotencia y duplicados
- Cada línea de payout se guarda en `raw_data.airbnb.lines` con una clave estable (`tipo|código|fecha|monto|cuenta|#n`). Reimportar o importar un archivo que se solapa suma sólo las líneas nuevas: estadías largas pagadas en varios payouts y payouts divididos entre dos cuentas quedan en una sola reserva.
- Si la reserva ya tenía un pago registrado a mano, el importador no crea pagos (no duplica el ingreso en la cuenta).
- Fechas: se detecta día/mes vs mes/día con los valores no ambiguos del archivo (antes `d/M/yyyy` se probaba siempre primero).
- **Posibles duplicados con otro código**: misma propiedad + mismas fechas (o fechas cruzadas con el mismo huésped) contra reservas de *cualquier* anuncio de la propiedad. Se ofrece vincular (la reserva existente adopta el código de Airbnb y conserva aseo/pagos/notas), crear nueva u omitir. Los duplicados ya existentes se fusionan en Problemas de datos → Reservas solapadas (`rpc_merge_bookings`, `supabase/migration_059_import_v2_utilities_merge.sql`).

## 4. Security Strategy
- **Auth:** Supabase Auth (JWT).
- **Authorization:** PostgreSQL Row Level Security (RLS) ensures users only access data where `owner_id == auth.uid()`.
