/**
 * Animation model editor: which analysis signal drives which visual parameter, how (curve,
 * range, smoothing), plus event pulses. Presets are read-only: editing one saves a copy.
 */
import { useState } from "react";
import { ScrollView, Switch, Text, View } from "react-native";
import Slider from "@react-native-community/slider";
import { EVENTS, PRESETS, SIGNALS, VIDEO_CONTROLS, defaultMapping, defaultPulse, newId, type AnimationModel, type Curve, type Mapping, type Pulse } from "@tts/core";
import { Button, Chip, Section } from "../components/Controls";
import { actions, activeModel, isPreset, useAppDispatch, useAppSelector } from "../state/store";
import { c, t } from "../theme";

const CURVES: Curve[] = ["linear", "ease-in", "ease-out", "smooth", "step", "invert"];
const SHAPES: Pulse["shape"][] = ["decay", "triangle", "hold"];

export function ModelScreen() {
  const d = useAppDispatch();
  const model = useAppSelector(activeModel);
  const user = useAppSelector((s) => s.models.user);
  const [open, setOpen] = useState<string | null>(null);

  /** Applies an edit; a preset is copied first so the starters stay intact. */
  const edit = (f: (m: AnimationModel) => AnimationModel) => {
    let base = model;
    if (isPreset(model.id)) base = { ...structuredClone(model), id: newId("model"), name: `${model.name} (mine)` };
    d(actions.save(f(structuredClone(base))));
  };
  const setMapping = (id: string, patch: Partial<Mapping>) => edit((m) => ({ ...m, mappings: m.mappings.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const setPulse = (id: string, patch: Partial<Pulse>) => edit((m) => ({ ...m, pulses: m.pulses.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));

  return (
    <ScrollView style={{ flex: 1, backgroundColor: c.bg }} contentContainerStyle={{ padding: 12, gap: 12 }}>
      <Section title="Model">
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {[...PRESETS, ...user].map((m) => (
            <Chip key={m.id} label={isPreset(m.id) ? `★ ${m.name}` : m.name} active={m.id === model.id} onPress={() => d(actions.select(m.id))} />
          ))}
        </ScrollView>
        {!!model.description && <Text style={t.text.dim}>{model.description}</Text>}
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button small label="Duplicate" variant="outline" onPress={() => d(actions.save({ ...structuredClone(model), id: newId("model"), name: `${model.name} copy` }))} />
          {!isPreset(model.id) && <Button small label="Delete" variant="subtle" onPress={() => d(actions.remove(model.id))} />}
        </View>
        {isPreset(model.id) && <Text style={t.text.dim}>★ = starter preset. Your first change saves it as your own model.</Text>}
      </Section>

      <Section title="Mappings" right={<Button small label="+ Add" variant="outline" onPress={() => edit((m) => ({ ...m, mappings: [...m.mappings, defaultMapping()] }))} />}>
        {model.mappings.map((mp) => {
          const expanded = open === mp.id;
          return (
            <View key={mp.id} style={{ borderWidth: 1, borderColor: expanded ? c.accent : c.border, padding: 10, gap: 8, backgroundColor: c.surface }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Switch value={mp.enabled} onValueChange={(v) => setMapping(mp.id, { enabled: v })} trackColor={{ true: c.accent, false: c.input }} thumbColor={c.textBright} />
                <Text onPress={() => setOpen(expanded ? null : mp.id)} style={{ flex: 1, fontFamily: t.fonts.text, color: c.text }}>
                  {label(SIGNALS, mp.source)} → {label(VIDEO_CONTROLS, mp.target)}
                </Text>
                <Text onPress={() => setOpen(expanded ? null : mp.id)} style={{ color: c.accentText, fontFamily: t.fonts.textBold }}>{expanded ? "Close" : "Edit"}</Text>
              </View>
              {expanded && (
                <View style={{ gap: 8 }}>
                  <Picker title="Signal" items={SIGNALS.map((s) => ({ id: s.id, label: s.label }))} value={mp.source} onChange={(v) => setMapping(mp.id, { source: v as Mapping["source"] })} />
                  <Picker title="Drives" items={VIDEO_CONTROLS.map((s) => ({ id: s.id, label: s.label }))} value={mp.target} onChange={(v) => setMapping(mp.id, { target: v })} />
                  <Picker title="Curve" items={CURVES.map((x) => ({ id: x, label: x }))} value={mp.curve} onChange={(v) => setMapping(mp.id, { curve: v as Curve })} />
                  <Range label="Output min" value={mp.outMin} onChange={(v) => setMapping(mp.id, { outMin: v })} />
                  <Range label="Output max" value={mp.outMax} onChange={(v) => setMapping(mp.id, { outMax: v })} />
                  <Range label="Attack ms" value={mp.attackMs} max={1000} step={10} onChange={(v) => setMapping(mp.id, { attackMs: v })} />
                  <Range label="Release ms" value={mp.releaseMs} max={2000} step={10} onChange={(v) => setMapping(mp.id, { releaseMs: v })} />
                  <Button small label="Remove mapping" variant="subtle" onPress={() => edit((m) => ({ ...m, mappings: m.mappings.filter((x) => x.id !== mp.id) }))} />
                </View>
              )}
            </View>
          );
        })}
      </Section>

      <Section title="Pulses" right={<Button small label="+ Add" variant="outline" onPress={() => edit((m) => ({ ...m, pulses: [...m.pulses, defaultPulse()] }))} />}>
        {model.pulses.length === 0 && <Text style={t.text.dim}>A pulse fires on an event (beat, kick, drop…) and briefly pushes a parameter.</Text>}
        {model.pulses.map((p) => {
          const expanded = open === p.id;
          return (
            <View key={p.id} style={{ borderWidth: 1, borderColor: expanded ? c.accent : c.border, padding: 10, gap: 8, backgroundColor: c.surface }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Switch value={p.enabled} onValueChange={(v) => setPulse(p.id, { enabled: v })} trackColor={{ true: c.accent, false: c.input }} thumbColor={c.textBright} />
                <Text onPress={() => setOpen(expanded ? null : p.id)} style={{ flex: 1, fontFamily: t.fonts.text, color: c.text }}>
                  On {label(EVENTS, p.event)} → {label(VIDEO_CONTROLS, p.target)}
                </Text>
                <Text onPress={() => setOpen(expanded ? null : p.id)} style={{ color: c.accentText, fontFamily: t.fonts.textBold }}>{expanded ? "Close" : "Edit"}</Text>
              </View>
              {expanded && (
                <View style={{ gap: 8 }}>
                  <Picker title="Event" items={EVENTS.map((e) => ({ id: e.id, label: e.label }))} value={p.event} onChange={(v) => setPulse(p.id, { event: v as Pulse["event"] })} />
                  <Picker title="Drives" items={VIDEO_CONTROLS.map((s) => ({ id: s.id, label: s.label }))} value={p.target} onChange={(v) => setPulse(p.id, { target: v })} />
                  <Picker title="Shape" items={SHAPES.map((x) => ({ id: x, label: x }))} value={p.shape} onChange={(v) => setPulse(p.id, { shape: v as Pulse["shape"] })} />
                  <Range label="Peak" value={p.outMax} onChange={(v) => setPulse(p.id, { outMax: v })} />
                  <Range label="Duration ms" value={p.durationMs} min={20} max={2000} step={10} onChange={(v) => setPulse(p.id, { durationMs: v })} />
                  <Button small label="Remove pulse" variant="subtle" onPress={() => edit((m) => ({ ...m, pulses: m.pulses.filter((x) => x.id !== p.id) }))} />
                </View>
              )}
            </View>
          );
        })}
      </Section>
    </ScrollView>
  );
}

function label(list: readonly { id: string; label: string }[], id: string): string {
  return list.find((x) => x.id === id)?.label ?? id;
}

function Picker({ title, items, value, onChange }: { title: string; items: { id: string; label: string }[]; value: string; onChange: (id: string) => void }) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontFamily: t.fonts.textBold, fontSize: 11, color: c.textDim, textTransform: "uppercase" }}>{title}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {items.map((i) => (
          <Chip key={i.id} label={i.label} active={i.id === value} onPress={() => onChange(i.id)} />
        ))}
      </ScrollView>
    </View>
  );
}

function Range({ label: text, value, onChange, min = 0, max = 1, step = 0.01 }: { label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number }) {
  return (
    <View>
      <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
        <Text style={{ fontFamily: t.fonts.textBold, fontSize: 11, color: c.textDim, textTransform: "uppercase" }}>{text}</Text>
        <Text style={{ fontFamily: t.fonts.text, fontSize: 12, color: c.text }}>{step < 1 ? value.toFixed(2) : Math.round(value)}</Text>
      </View>
      <Slider value={value} minimumValue={min} maximumValue={max} step={step} onSlidingComplete={onChange} minimumTrackTintColor={c.accent} maximumTrackTintColor={c.border} thumbTintColor={c.accentHover} />
    </View>
  );
}
