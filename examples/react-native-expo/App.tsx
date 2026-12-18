import { useEffect, useState } from "react";
import { Linking, Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import {
  DataFestProvider,
  buildMobileScreenPath,
  createAsyncStorageAdapter,
  createNetInfoAdapter,
  useDataFest,
  useDataFestScreen,
  useDataFestTrack,
} from "@datafest/sdk/react-native";

const WEB_APP_ORIGIN = process.env.EXPO_PUBLIC_WEB_ORIGIN ?? "https://app.example.test";
const DEFAULT_API_URL =
  Platform.OS === "android"
    ? "http://10.0.2.2:3000/api/events"
    : "http://localhost:3000/api/events";
const DATAFEST_API_URL = process.env.EXPO_PUBLIC_DATAFEST_API_URL ?? DEFAULT_API_URL;
const DATAFEST_WEBSITE_ID =
  process.env.EXPO_PUBLIC_DATAFEST_WEBSITE_ID ?? "dfid_example000000000001";
const DATAFEST_DOMAIN = process.env.EXPO_PUBLIC_DATAFEST_DOMAIN ?? "app.example.test";

const storage = createAsyncStorageAdapter(AsyncStorage);
const netInfo = createNetInfoAdapter(NetInfo);

function MobileDemoScreen() {
  const [screen, setScreen] = useState<"Home" | "Paywall">("Home");
  const [status, setStatus] = useState("Ready");
  const client = useDataFest();
  const track = useDataFestTrack();
  const platform = Platform.OS === "android" ? "android" : "ios";
  const currentVirtualPath = buildMobileScreenPath(platform, screen);

  useDataFestScreen(screen, { surface: "expo_example" });

  useEffect(() => {
    const syncIncomingDeepLink = (rawUrl: string | null) => {
      if (!rawUrl || !client) return;
      try {
        const parsed = new URL(rawUrl);
        const webVisitorId = parsed.searchParams.get("_df_vid");
        const screenParam = parsed.searchParams.get("screen");
        if (webVisitorId) {
          void client.track("web_to_app_handoff", { web_visitor_id: webVisitorId });
        }
        if (screenParam === "Paywall") {
          setScreen("Paywall");
        }
      } catch {
      }
    };

    void Linking.getInitialURL().then(syncIncomingDeepLink);
    const subscription = Linking.addEventListener("url", (event) => {
      syncIncomingDeepLink(event.url);
    });
    return () => {
      subscription.remove();
    };
  }, [client]);

  const handleIdentifyAndTrack = async () => {
    if (!client) return;
    await client.identify("usr_mobile_01", { name: "Alex Taylor", plan: "trial" });
    await track("cta_clicked", { screen, placement: "hero" });
    await client.flush();
    const vid = await client.getVisitorId();
    setStatus(`Tracked ${currentVirtualPath} for ${vid.slice(0, 8)}`);
  };

  const handleOpenWebCheckout = async () => {
    if (!client) return;
    const vid = await client.getVisitorId();
    const target = `${WEB_APP_ORIGIN}/checkout?_df_vid=${encodeURIComponent(vid)}&plan=pro`;
    await track("checkout_opened", { target: "web" });
    await Linking.openURL(target);
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.card}>
        <Text style={styles.title}>DataFest Expo Example</Text>
        <Text style={styles.subtitle}>
          Active screen: {screen} ({currentVirtualPath})
        </Text>
        <View style={styles.row}>
          <Pressable style={styles.button} onPress={() => setScreen("Home")}>
            <Text style={styles.buttonText}>Home</Text>
          </Pressable>
          <Pressable style={styles.button} onPress={() => setScreen("Paywall")}>
            <Text style={styles.buttonText}>Paywall</Text>
          </Pressable>
        </View>
        <Pressable style={styles.primaryButton} onPress={() => void handleIdentifyAndTrack()}>
          <Text style={styles.primaryButtonText}>Identify & Track Goal</Text>
        </Pressable>
        <Pressable style={styles.secondaryButton} onPress={() => void handleOpenWebCheckout()}>
          <Text style={styles.buttonText}>Open Linked Web Checkout</Text>
        </Pressable>
        <Text style={styles.status}>{status}</Text>
      </View>
    </SafeAreaView>
  );
}

export default function App() {
  const platform = Platform.OS === "android" ? "android" : "ios";
  return (
    <DataFestProvider
      config={{
        websiteId: DATAFEST_WEBSITE_ID,
        domain: DATAFEST_DOMAIN,
        apiUrl: DATAFEST_API_URL,
        platform,
        storage,
        netInfo,
        deviceInfo: {
          osName: Platform.OS,
          osVersion: String(Platform.Version),
        },
      }}
    >
      <MobileDemoScreen />
    </DataFestProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#1f1f1f",
    justifyContent: "center",
    padding: 20,
  },
  card: {
    backgroundColor: "#262626",
    borderRadius: 16,
    padding: 20,
    gap: 12,
  },
  title: {
    color: "#dedddc",
    fontSize: 20,
    fontWeight: "700",
  },
  subtitle: {
    color: "#aba8a7",
    fontSize: 14,
  },
  row: {
    flexDirection: "row",
    gap: 8,
  },
  button: {
    flex: 1,
    backgroundColor: "#2c2c2c",
    borderRadius: 10,
    paddingVertical: 10,
    alignItems: "center",
  },
  primaryButton: {
    backgroundColor: "#8dcdff",
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
  },
  secondaryButton: {
    backgroundColor: "#2c2c2c",
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: "center",
  },
  buttonText: {
    color: "#dedddc",
    fontWeight: "600",
  },
  primaryButtonText: {
    color: "#1f1f1f",
    fontWeight: "700",
  },
  status: {
    color: "#8dcdff",
    fontSize: 12,
  },
});
