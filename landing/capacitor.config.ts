import type { CapacitorConfig } from "@capacitor/cli";

const serverUrl = process.env.CAPACITOR_SERVER_URL?.trim() || "https://app.getseeapp.com";
const serverHost = (() => {
  try {
    return new URL(serverUrl).hostname;
  } catch {
    return "app.getseeapp.com";
  }
})();

const config: CapacitorConfig = {
  appId: "com.getseeapp.see",
  appName: "SEE",
  webDir: "mobile-shell",
  backgroundColor: "#f4efe4",
  server: {
    url: serverUrl,
    cleartext: serverUrl.startsWith("http://"),
    androidScheme: "https",
    errorPath: "index.html",
    // Keep only SEE domains inside the WebView so external links (e.g. Google Maps
    // or external OAuth/browser pages) open natively via Android Intents.
    allowNavigation: Array.from(new Set([serverHost, "app.getseeapp.com", "*.getseeapp.com"])),
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  plugins: {
    StatusBar: {
      overlaysWebView: false,
      style: "LIGHT",
      backgroundColor: "#f4efe4",
    },
    SystemBars: {
      insetsHandling: "css",
      style: "LIGHT",
    },
  },
};

export default config;
