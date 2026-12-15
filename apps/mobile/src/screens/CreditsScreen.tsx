import { Text, View } from "react-native";
import { PopuriCredits } from "@popuri/kit/native";
import { kvStore } from "../state/store";
import { c, t } from "../theme";

export function CreditsScreen() {
  return (
    <PopuriCredits currentAppId="track-to-something" store={kvStore}>
      <View style={{ gap: 6 }}>
        <Text style={t.text.body}>Live audio analysis (BPM, key, kicks, snares, energy bands) turned into audio-reactive visuals, all computed on this device.</Text>
        <Text style={t.text.dim}>Audio: react-native-audio-api (Software Mansion). Rendering: expo-gl, WebGL2 shaders. Fonts: Staatliches and DM Sans (SIL Open Font License).</Text>
        <Text style={{ ...t.text.dim, color: c.textDim }}>Tempo detection ideas from D. Ellis, "Beat Tracking by Dynamic Programming" (2007); key profiles from Krumhansl and Kessler (1982).</Text>
      </View>
    </PopuriCredits>
  );
}
