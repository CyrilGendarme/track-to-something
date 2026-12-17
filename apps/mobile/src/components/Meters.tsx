/** Compact live view of the analysis (refreshed 8 times a second, not every frame). */
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { SIGNALS, consensusBpm } from "@tts/core";
import { audio } from "../audio/instance";
import { c, t } from "../theme";

const SHOWN = ["immediate_energy", "bass_energy", "mid_energy", "high_energy", "kick", "snare", "hihat", "onset_strength", "brightness", "beat_phase"] as const;
const IDX = SHOWN.map((id) => SIGNALS.findIndex((s) => s.id === id));

export function Meters() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 125);
    return () => clearInterval(id);
  }, []);
  const s = audio.signals;
  const [bpm] = consensusBpm(audio.engine.bpmEstimates);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontFamily: t.fonts.display, fontSize: 22, letterSpacing: 2, color: c.textBright }}>
        {bpm ? `${bpm.toFixed(1)} BPM` : "— BPM"} <Text style={{ color: c.accentText }}>· {audio.key ?? "—"}</Text>
      </Text>
      {SHOWN.map((id, i) => {
        const v = Math.max(0, Math.min(1, s[IDX[i]] ?? 0));
        return (
          <View key={id} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={{ width: 120, fontFamily: t.fonts.text, fontSize: 12, color: c.textDim }}>{SIGNALS[IDX[i]].label}</Text>
            <View style={{ flex: 1, height: 6, backgroundColor: c.input }}>
              <View style={{ width: `${v * 100}%`, height: 6, backgroundColor: c.accent }} />
            </View>
          </View>
        );
      })}
      <Text style={t.text.dim}>Analysis {audio.cpu.toFixed(1)} % CPU</Text>
    </View>
  );
}
