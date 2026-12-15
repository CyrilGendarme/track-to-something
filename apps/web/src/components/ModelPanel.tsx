import { ActionIcon, Button, Divider, FileButton, Group, Menu, NumberInput, RangeSlider, Select, Stack, Switch, Text, TextInput, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  CONTROLS,
  EVENTS,
  SIGNALS,
  SIGNAL_INDEX,
  defaultMapping,
  defaultPulse,
  parseModel,
  type AnimationModel,
  type Curve,
  type Mapping,
  type ModelRunner,
  type Pulse,
} from "@tts/core";
import { useEffect, useRef } from "react";
import { MdAdd, MdContentCopy, MdDelete, MdDownload, MdMoreVert, MdUpload } from "react-icons/md";
import { downloadJson, duplicate, isPreset } from "../state/models";

const TIER_LABEL = { fast: "Fast (~6 ms)", medium: "Medium (~25 ms)", slow: "Slow (150 ms)", tempo: "Tempo" } as const;
const SIGNAL_OPTIONS = (["fast", "medium", "slow", "tempo"] as const).map((tier) => ({
  group: TIER_LABEL[tier],
  items: SIGNALS.filter((s) => s.tier === tier).map((s) => ({ value: s.id, label: s.label })),
}));
const TARGET_GROUPS = [
  { group: "Video", items: CONTROLS.filter((c) => c.id.startsWith("video.")).map((c) => ({ value: c.id, label: c.label })) },
  { group: "LED lights (desktop)", items: CONTROLS.filter((c) => c.id.startsWith("lights.")).map((c) => ({ value: c.id, label: c.label })) },
];
const CURVES: { value: Curve; label: string }[] = [
  { value: "linear", label: "Linear" },
  { value: "ease-in", label: "Ease in" },
  { value: "ease-out", label: "Ease out" },
  { value: "smooth", label: "S-curve" },
  { value: "step", label: "Step" },
  { value: "invert", label: "Inverted" },
];

function targetOptions(current: string) {
  const midi = current.startsWith("midi.") ? [{ group: "MIDI CC", items: [{ value: current, label: `MIDI ch ${Number(current.split(".")[1]) + 1} CC ${current.split(".")[2]}` }] }] : [];
  return [...TARGET_GROUPS, ...midi];
}

interface Props {
  models: AnimationModel[];
  model: AnimationModel;
  runner: ModelRunner | null;
  onSelect(id: string): void;
  onChange(m: AnimationModel): void;
  onDelete(id: string): void;
}

export function ModelPanel({ models, model, runner, onSelect, onChange, onDelete }: Props) {
  const readOnly = isPreset(model.id);
  /** Presets are read-only: the first edit makes a copy and selects it. */
  const edit = (next: AnimationModel) => onChange(readOnly ? { ...next, id: duplicate(model).id, name: `${model.name} (edited)` } : next);
  const setMapping = (i: number, patch: Partial<Mapping>) => edit({ ...model, mappings: model.mappings.map((m, j) => (j === i ? { ...m, ...patch } : m)) });
  const setPulse = (i: number, patch: Partial<Pulse>) => edit({ ...model, pulses: model.pulses.map((p, j) => (j === i ? { ...p, ...patch } : p)) });

  const importFile = async (f: File | null) => {
    if (!f) return;
    try {
      const m = parseModel(JSON.parse(await f.text()));
      onChange({ ...m, id: duplicate(m).id });
      notifications.show({ message: `Imported “${m.name}”` });
    } catch (e) {
      notifications.show({ color: "red", message: `Not a valid model: ${(e as Error).message}` });
    }
  };

  return (
    <Stack gap="md">
      <Group align="end" gap="xs" wrap="nowrap">
        <Select
          label="Animation model"
          style={{ flex: 1 }}
          data={[
            { group: "Presets", items: models.filter((m) => isPreset(m.id)).map((m) => ({ value: m.id, label: m.name })) },
            { group: "Yours", items: models.filter((m) => !isPreset(m.id)).map((m) => ({ value: m.id, label: m.name })) },
          ]}
          value={model.id}
          onChange={(v) => v && onSelect(v)}
          allowDeselect={false}
        />
        <Menu position="bottom-end">
          <Menu.Target>
            <ActionIcon variant="default" size="lg" aria-label="Model actions">
              <MdMoreVert />
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item leftSection={<MdContentCopy />} onClick={() => onChange(duplicate(model))}>
              Duplicate
            </Menu.Item>
            <Menu.Item leftSection={<MdDownload />} onClick={() => downloadJson(model)}>
              Export JSON
            </Menu.Item>
            <FileButton accept="application/json,.json" onChange={(f) => void importFile(f)}>
              {(props) => (
                <Menu.Item {...props} leftSection={<MdUpload />} closeMenuOnClick={false}>
                  Import JSON
                </Menu.Item>
              )}
            </FileButton>
            {!readOnly && (
              <Menu.Item color="red" leftSection={<MdDelete />} onClick={() => onDelete(model.id)}>
                Delete
              </Menu.Item>
            )}
          </Menu.Dropdown>
        </Menu>
      </Group>
      {readOnly ? (
        <Text size="xs" c="dimmed">
          {model.description} Presets are read-only: any change saves your own copy.
        </Text>
      ) : (
        <TextInput label="Name" value={model.name} onChange={(e) => edit({ ...model, name: e.currentTarget.value })} />
      )}

      <Divider label="Mappings: feature → effect" labelPosition="left" />
      {model.mappings.map((m, i) => (
        <MappingRow key={m.id} m={m} runner={runner} onChange={(p) => setMapping(i, p)} onDelete={() => edit({ ...model, mappings: model.mappings.filter((_, j) => j !== i) })} />
      ))}
      <Button variant="default" leftSection={<MdAdd />} onClick={() => edit({ ...model, mappings: [...model.mappings, defaultMapping()] })}>
        Add mapping
      </Button>

      <Divider label="Pulses: event → envelope" labelPosition="left" />
      {model.pulses.map((p, i) => (
        <div key={p.id} className="tts-mapping" data-enabled={p.enabled}>
          <Group gap="xs" wrap="nowrap" align="end">
            <Switch checked={p.enabled} onChange={(e) => setPulse(i, { enabled: e.currentTarget.checked })} aria-label="Enabled" mb={6} />
            <Select size="xs" label="On" data={EVENTS.map((e) => ({ value: e.id, label: e.label }))} value={p.event} onChange={(v) => v && setPulse(i, { event: v as Pulse["event"] })} style={{ flex: 1 }} />
            <Select size="xs" label="Pulse" data={targetOptions(p.target)} value={p.target} onChange={(v) => v && setPulse(i, { target: v })} searchable style={{ flex: 1.3 }} />
            <ActionIcon variant="subtle" color="gray" aria-label="Delete pulse" onClick={() => edit({ ...model, pulses: model.pulses.filter((_, j) => j !== i) })} mb={2}>
              <MdDelete />
            </ActionIcon>
          </Group>
          <Group gap="xs" mt="xs" grow>
            <NumberInput size="xs" label="Peak" min={0} max={1} step={0.05} decimalScale={2} value={p.outMax} onChange={(v) => setPulse(i, { outMax: Number(v) })} />
            <NumberInput size="xs" label="Duration (ms)" min={10} max={5000} step={10} value={p.durationMs} onChange={(v) => setPulse(i, { durationMs: Number(v) })} />
            <Select size="xs" label="Shape" data={[{ value: "triangle", label: "Up & down" }, { value: "decay", label: "Hit & decay" }, { value: "hold", label: "Hold" }]} value={p.shape} onChange={(v) => v && setPulse(i, { shape: v as Pulse["shape"] })} />
          </Group>
        </div>
      ))}
      <Button variant="default" leftSection={<MdAdd />} onClick={() => edit({ ...model, pulses: [...model.pulses, defaultPulse()] })}>
        Add pulse
      </Button>

      <Divider label="Progressive effects" labelPosition="left" />
      <Switch
        label="Random long ramps at bar boundaries"
        checked={!!model.progressive?.enabled}
        onChange={(e) =>
          edit({ ...model, progressive: { probabilityPerBar: 0.25, targets: ["video.bleach", "video.solarize", "video.posterize"], beatChoices: [8, 16, 32], ...model.progressive, enabled: e.currentTarget.checked } })
        }
      />
      {model.progressive?.enabled && (
        <NumberInput
          size="xs"
          label="Chance per bar"
          min={0}
          max={1}
          step={0.05}
          decimalScale={2}
          value={model.progressive.probabilityPerBar}
          onChange={(v) => edit({ ...model, progressive: { ...model.progressive!, probabilityPerBar: Number(v) } })}
        />
      )}
    </Stack>
  );
}

function MappingRow({ m, runner, onChange, onDelete }: { m: Mapping; runner: ModelRunner | null; onChange(p: Partial<Mapping>): void; onDelete(): void }) {
  const live = useRef<HTMLElement>(null);
  const def = SIGNALS[SIGNAL_INDEX[m.source]];
  const span = Math.max(1e-6, def.max - def.min);
  const step = span / 100;

  // Live output bar (direct DOM write, ~30 Hz).
  useEffect(() => {
    if (!runner) return;
    const id = setInterval(() => {
      if (live.current) live.current.style.width = `${(runner.values[m.target] ?? 0) * 100}%`;
    }, 33);
    return () => clearInterval(id);
  }, [runner, m.target]);

  return (
    <div className="tts-mapping" data-enabled={m.enabled}>
      <Group gap="xs" wrap="nowrap" align="end">
        <Switch checked={m.enabled} onChange={(e) => onChange({ enabled: e.currentTarget.checked })} aria-label="Enabled" mb={6} />
        <Select
          size="xs"
          label="Feature"
          data={SIGNAL_OPTIONS}
          value={m.source}
          searchable
          onChange={(v) => {
            if (!v) return;
            const s = SIGNALS[SIGNAL_INDEX[v as Mapping["source"]]];
            onChange({ source: v as Mapping["source"], inMin: s.min, inMax: s.max });
          }}
          style={{ flex: 1 }}
        />
        <Select size="xs" label="Effect" data={targetOptions(m.target)} value={m.target} searchable onChange={(v) => v && onChange({ target: v })} style={{ flex: 1 }} />
        <ActionIcon variant="subtle" color="gray" aria-label="Delete mapping" onClick={onDelete} mb={2}>
          <MdDelete />
        </ActionIcon>
      </Group>
      <Stack gap={2} mt="xs">
        <Text size="xs" c="dimmed">
          Input range {m.inMin.toFixed(def.max > 10 ? 0 : 2)} – {m.inMax.toFixed(def.max > 10 ? 0 : 2)}
        </Text>
        <RangeSlider size="sm" min={def.min} max={def.max} step={step} minRange={step} value={[m.inMin, m.inMax]} onChange={([a, b]) => onChange({ inMin: a, inMax: b })} label={(v) => v.toFixed(def.max > 10 ? 0 : 2)} />
        <Text size="xs" c="dimmed" mt={4}>
          Output {Math.round(m.outMin * 100)} – {Math.round(m.outMax * 100)} %
        </Text>
        <RangeSlider size="sm" min={0} max={1} step={0.01} minRange={0} value={[m.outMin, m.outMax]} onChange={([a, b]) => onChange({ outMin: a, outMax: b })} label={(v) => `${Math.round(v * 100)}%`} />
      </Stack>
      <Group gap="xs" mt="xs" grow>
        <Select size="xs" label="Curve" data={CURVES} value={m.curve} onChange={(v) => v && onChange({ curve: v as Curve })} />
        <Tooltip label="Time to rise (0 = instant)">
          <NumberInput size="xs" label="Attack ms" min={0} max={5000} step={5} value={m.attackMs} onChange={(v) => onChange({ attackMs: Number(v) })} />
        </Tooltip>
        <Tooltip label="Time to fall back">
          <NumberInput size="xs" label="Release ms" min={0} max={10000} step={10} value={m.releaseMs} onChange={(v) => onChange({ releaseMs: Number(v) })} />
        </Tooltip>
      </Group>
      <div className="tts-meter" style={{ marginTop: 8 }} aria-hidden>
        <i ref={live} />
      </div>
    </div>
  );
}
