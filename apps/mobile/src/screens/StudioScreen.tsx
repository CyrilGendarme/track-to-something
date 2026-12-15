import { useRef, useState } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useKeepAwake } from "expo-keep-awake";
import { GENERATED_PATTERNS } from "@tts/visuals";
import { audio } from "../audio/instance";
import { Stage, type StageStats } from "../components/Stage";
import { Meters } from "../components/Meters";
import { Button, Chip, Section } from "../components/Controls";
import { actions, activeModel, useAppDispatch, useAppSelector } from "../state/store";
import { c, t } from "../theme";

const RESOLUTIONS: { label: string; size: [number, number] }[] = [
  { label: "540p", size: [960, 540] },
  { label: "720p", size: [1280, 720] },
  { label: "1080p", size: [1920, 1080] },
];

export function StudioScreen() {
  useKeepAwake();
  const d = useAppDispatch();
  const st = useAppSelector((s) => s.ui);
  const model = useAppSelector(activeModel);
  const stats = useRef<StageStats>({ fps: 0, frameMs: 0 });
  const [busy, setBusy] = useState(false);
  const [hud, setHud] = useState("");
  const { width, height } = useWindowDimensions();
  const landscape = width > height;

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    d(actions.setError(null));
    try {
      await f();
    } catch (e) {
      d(actions.setError(e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const useMic = () =>
    run(async () => {
      await audio.useMic();
      d(actions.setInput({ input: "mic" }));
    });
  const pickFile = () =>
    run(async () => {
      const r = await DocumentPicker.getDocumentAsync({ type: "audio/*", copyToCacheDirectory: true });
      if (r.canceled || !r.assets?.length) return;
      await audio.useFile(r.assets[0].uri, r.assets[0].name);
      d(actions.setInput({ input: "file", fileName: r.assets[0].name }));
    });
  const stopInput = () =>
    run(async () => {
      await audio.stop();
      d(actions.setInput({ input: "none" }));
    });
  const pickImage = () =>
    run(async () => {
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.9 });
      if (r.canceled || !r.assets?.length) return;
      const a = r.assets[0];
      d(actions.setBackground({ kind: "image", uri: a.uri, width: a.width, height: a.height }));
    });

  const stageHeight = landscape ? height : Math.round((width * 9) / 16);
  const stage = (
    <Pressable
      accessibilityLabel="Visual output. Long-press to toggle full screen."
      onLongPress={() => d(actions.setImmersive(!st.immersive))}
      onPress={() => setHud(`${stats.current.fps.toFixed(0)} fps · ${stats.current.frameMs.toFixed(1)} ms/frame · analysis ${audio.cpu.toFixed(1)} % CPU`)}
      style={{ width: "100%", height: st.immersive ? "100%" : stageHeight, backgroundColor: "#000" }}
    >
      <Stage model={model} background={st.background} resolution={st.resolution} stats={stats} />
      {!!hud && (
        <Text style={{ position: "absolute", left: 8, top: 8, fontFamily: t.fonts.text, fontSize: 11, color: c.textBright, backgroundColor: "#000a", paddingHorizontal: 6, paddingVertical: 2 }}>{hud}</Text>
      )}
    </Pressable>
  );

  if (st.immersive) return <View style={{ flex: 1, backgroundColor: "#000" }}>{stage}</View>;

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      {stage}
      <ScrollView contentContainerStyle={{ padding: 12, gap: 12 }}>
        {!!st.error && <Text style={{ color: c.accentText, fontFamily: t.fonts.text }}>{st.error}</Text>}
        <Section title="Input" right={<Text style={t.text.dim}>{st.input === "file" ? st.fileName : st.input === "mic" ? "Microphone" : "Off"}</Text>}>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            <Button label="Microphone" onPress={useMic} disabled={busy} variant={st.input === "mic" ? "filled" : "outline"} small />
            <Button label="Audio file" onPress={pickFile} disabled={busy} variant={st.input === "file" ? "filled" : "outline"} small />
            {st.input !== "none" && <Button label="Stop" onPress={stopInput} disabled={busy} variant="subtle" small />}
          </View>
          <Meters />
        </Section>
        <Section title="Background">
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {GENERATED_PATTERNS.map((p) => (
              <Chip key={p.id} label={p.label} active={st.background.kind === "pattern" && st.background.pattern === p.id} onPress={() => d(actions.setBackground({ kind: "pattern", pattern: p.id }))} />
            ))}
            <Chip label="From photos…" active={st.background.kind === "image"} onPress={pickImage} />
          </View>
        </Section>
        <Section title="Output">
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {RESOLUTIONS.map((r) => (
              <Chip key={r.label} label={r.label} active={st.resolution[0] === r.size[0]} onPress={() => d(actions.setResolution(r.size))} />
            ))}
          </View>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button label="Full screen" onPress={() => d(actions.setImmersive(true))} small />
          </View>
          <Text style={t.text.dim}>Long-press the picture to leave full screen. Tap it for fps and CPU. Recording the output is coming in a later version.</Text>
        </Section>
      </ScrollView>
    </View>
  );
}
