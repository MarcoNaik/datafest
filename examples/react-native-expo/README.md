# React Native / Expo Example

Track iOS and Android screens, custom conversion goals, visitor identification, offline queues, and unified web-to-app funnels with `@datafest/sdk/react-native`.

## Features Demonstrated

- **Virtual Mobile URLs**: `useDataFestScreen("Home")` emits `datafest://ios/Home` or `datafest://android/Home` for unified mobile and web funnels.
- **Offline Queueing**: `createAsyncStorageAdapter(AsyncStorage)` and `createNetInfoAdapter(NetInfo)` persist events offline and flush with exponential backoff when connectivity returns.
- **Web-to-App and App-to-Web Linking**: Reads `_df_vid` from deep links and appends `_df_vid` when opening external web checkout URLs.
- **Expo Environment Variables**: Uses `EXPO_PUBLIC_DATAFEST_WEBSITE_ID`, `EXPO_PUBLIC_DATAFEST_API_URL`, and `EXPO_PUBLIC_DATAFEST_DOMAIN`.

## Packages: Workspace vs. Published

`package.json` pins `@datafest/sdk` to `^0.1.0` for standalone Expo apps consuming published packages from npm. When running inside this monorepo before npm publishing, set `"@datafest/sdk": "workspace:*"` in `package.json`, add `"examples/react-native-expo"` to root `package.json` `"workspaces"`, and run `bun install`.

## Setup

1. Install the DataFest SDK and Expo peer dependencies in your app:

```bash
npx expo install @datafest/sdk @react-native-async-storage/async-storage @react-native-community/netinfo
```

2. Set `.env`:

```dotenv
EXPO_PUBLIC_DATAFEST_WEBSITE_ID=dfid_your_site_id
EXPO_PUBLIC_DATAFEST_API_URL=http://localhost:3000/api/events
EXPO_PUBLIC_DATAFEST_DOMAIN=app.example.test
EXPO_PUBLIC_WEB_ORIGIN=https://app.example.com
```

For local development against a DataFest server on your workstation:
- **iOS Simulator**: `http://localhost:3000/api/events` reaches the host directly.
- **Android Emulator**: `App.tsx` defaults to `http://10.0.2.2:3000/api/events`, which routes to your host `localhost:3000`.
- **Physical Device**: set `EXPO_PUBLIC_DATAFEST_API_URL` to your computer's LAN IP (for example `http://192.168.1.50:3000/api/events`).

3. Start Expo (`npx expo start`) and confirm `datafest://ios/*` or `datafest://android/*` pageviews arrive in DataFest.
