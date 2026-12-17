import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Provider } from "react-redux";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useFonts } from "expo-font";
import * as SplashScreen from "expo-splash-screen";
import { PopuriSplash, nativeFontAssets } from "@popuri/kit/native";
import { actions, loadModels, store, useAppDispatch, useAppSelector, type Tab } from "./src/state/store";
import { StudioScreen } from "./src/screens/StudioScreen";
import { ModelScreen } from "./src/screens/ModelScreen";
import { CreditsScreen } from "./src/screens/CreditsScreen";
import { c, t } from "./src/theme";

// The native splash (app.json, #111111) stays until the first frame; then the animated Popuri
// launch screen covers the app until the fonts and the saved models are loaded.
SplashScreen.preventAutoHideAsync().catch(() => {});

const TABS: { id: Tab; label: string }[] = [
  { id: "studio", label: "Studio" },
  { id: "model", label: "Animation" },
  { id: "credits", label: "Credits" },
];

function Shell() {
  const d = useAppDispatch();
  const tab = useAppSelector((s) => s.ui.tab);
  const immersive = useAppSelector((s) => s.ui.immersive);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: immersive ? "#000" : c.bg }} edges={immersive ? [] : ["top", "bottom"]}>
      <StatusBar style="light" hidden={immersive} />
      {!immersive && (
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderColor: c.border, gap: 12 }}>
          <Text style={{ ...t.text.heading, flex: 1 }}>Track to Something</Text>
        </View>
      )}
      {/* Studio stays mounted (keeps the GL context and the audio running) */}
      <View style={{ flex: 1, display: tab === "studio" ? "flex" : "none" }}>
        <StudioScreen />
      </View>
      {tab === "model" && !immersive && <ModelScreen />}
      {tab === "credits" && !immersive && <CreditsScreen />}
      {!immersive && (
        <View style={{ flexDirection: "row", borderTopWidth: 1, borderColor: c.border, backgroundColor: c.panel }}>
          {TABS.map((x) => (
            <Pressable key={x.id} accessibilityRole="tab" accessibilityState={{ selected: tab === x.id }} onPress={() => d(actions.setTab(x.id))} style={{ flex: 1, paddingVertical: 12, alignItems: "center", borderTopWidth: 2, borderColor: tab === x.id ? c.accent : "transparent" }}>
              <Text style={{ fontFamily: t.fonts.display, letterSpacing: 1.6, fontSize: 16, color: tab === x.id ? c.textBright : c.textDim }}>{x.label.toUpperCase()}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  const [fontsLoaded, fontError] = useFonts(nativeFontAssets);
  const fontsReady = fontsLoaded || fontError !== null;
  const [modelsReady, setModelsReady] = useState(false);

  useEffect(() => {
    loadModels().finally(() => setModelsReady(true));
    SplashScreen.hideAsync().catch(() => {});
  }, []);

  return (
    <Provider store={store}>
      <SafeAreaProvider>
        <View style={{ flex: 1, backgroundColor: c.bg }}>
          {/* On a font error, carry on with system fonts rather than staying stuck */}
          {fontsReady && <Shell />}
          <PopuriSplash appName="Track to Something" appId="track-to-something" ready={fontsReady && modelsReady} />
        </View>
      </SafeAreaProvider>
    </Provider>
  );
}
