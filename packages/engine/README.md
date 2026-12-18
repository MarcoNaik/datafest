# @datafest/engine

Runtime-agnostic DataFest HTTP router, payment webhook processors, FX conversion, alerts, source connectors, synthetic seeder, and importers.

## Exports

- `@datafest/engine`: re-exports router, crypto, FX, payments, alerts, connectors, seeder, and importer modules.
- `@datafest/engine/router`: `createDataFestHandler` fetch handler for `/api/*`, `/js/*`, `/oauth/*`, and `/.well-known/*`.
- `@datafest/engine/payments`: `createDefaultPaymentAdapters` and `processPaymentEvents` for 8 payment providers.
- `@datafest/engine/crypto`: `parseEncryptionKeyRing`, `encryptSecretWithAad`, `createPbkdf2PasswordHasher`, and `sha256Hex`.
- `@datafest/engine/fx`: `CachedHttpFxRateProvider`, `StubFxRateProvider`, and `StaticFxRateProvider`.
- `@datafest/engine/connectors`: `connectSourceIntegration` and `syncSourceIntegration`.
- `@datafest/engine/importer`: `runJsonImport`, `runPlausibleZipImport`, `runCsvImport`, and `rollbackImportRun`.
- `@datafest/engine/seeder`: `seedSyntheticWorkspace`.
- `@datafest/engine/alerts`: `saveAlertWithGuard`, `evaluateAlertsForEvents`, and `runDigestReport`.

## Usage

```ts
import { createDataFestHandler } from "@datafest/engine/router";
import { StubFxRateProvider } from "@datafest/engine/fx";
import { scriptAssets } from "@datafest/sdk/assets";

const handler = createDataFestHandler({ store, auth, scriptAssets, fxRates: new StubFxRateProvider() });
```
