# Local electricity purchase simulation
Electricity simulation is not a staging or production vending mode. A configured test tariff alone cannot authorize a debit.
For a synthetic local wallet only, run the backend with:
```sh
NODE_ENV=test
OYI_ALLOW_ISOLATED_ELECTRICITY_SIMULATION=true
SUPABASE_URL=http://127.0.0.1:55321
```
Use only a disposable Supabase instance (including its own local credentials), never a localhost tunnel to a deployed database. Use fake service accounts and meter references, and keep outbound providers unconfigured. Demo tokens cannot vend a live meter.

The regression does not need a running database: build the backend, then run `node scripts/electricity-purchase-reconciliation-regression.mjs`. Its fixture intercepts all storage, wallet and provider calls; no balance or service changes are made.
