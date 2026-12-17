import { Alert, Button, FileButton, Group, Select, SegmentedControl, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useState } from "react";
import { MdAudiotrack, MdMic, MdSpeaker } from "react-icons/md";
import type { AudioPipeline, SourceKind } from "../audio/AudioPipeline";
import { desktop } from "../desktop";

interface Props {
  audio: AudioPipeline | null;
  ensureAudio: () => Promise<AudioPipeline>;
}

export function InputPanel({ audio, ensureAudio }: Props) {
  const [kind, setKind] = useState<SourceKind>("mic");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (audio) void audio.listInputs().then(setDevices);
  }, [audio, active]);

  const run = async (label: string, fn: (a: AudioPipeline) => Promise<unknown>) => {
    setBusy(true);
    try {
      const a = await ensureAudio();
      await fn(a);
      setActive(label);
    } catch (e) {
      notifications.show({ color: "red", title: "Audio input", message: String((e as Error).message ?? e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack gap="md">
      <SegmentedControl
        fullWidth
        value={kind}
        onChange={(v) => setKind(v as SourceKind)}
        data={[
          { value: "mic", label: "Mic / line in" },
          { value: "file", label: "File" },
          { value: "system", label: desktop ? "System audio" : "Tab audio" },
        ]}
      />
      {kind === "mic" && (
        <Stack gap="xs">
          <Select
            label="Input device"
            placeholder={devices.length ? "Default input" : "Allow the mic once to list devices"}
            data={devices.map((d) => ({ value: d.deviceId, label: d.label || "Unnamed input" }))}
            value={deviceId}
            onChange={setDeviceId}
            clearable
          />
          <Button leftSection={<MdMic />} loading={busy} onClick={() => void run("Microphone", (a) => a.useMic(deviceId ?? undefined))}>
            Listen
          </Button>
        </Stack>
      )}
      {kind === "file" && (
        <Stack gap="xs">
          <Text size="sm" c="dimmed">
            Plays the track (looped) and analyses it. You can also drop it on the preview.
          </Text>
          <FileButton accept="audio/*" onChange={(f) => f && void run(f.name, (a) => a.useFile(f))}>
            {(props) => (
              <Button {...props} leftSection={<MdAudiotrack />} loading={busy}>
                Choose a track
              </Button>
            )}
          </FileButton>
        </Stack>
      )}
      {kind === "system" && (
        <Stack gap="xs">
          <Text size="sm" c="dimmed">
            {desktop ? "Captures what your computer plays (loopback)." : "Pick a browser tab and tick “Share tab audio” (Chrome / Edge)."}
          </Text>
          <Button leftSection={<MdSpeaker />} loading={busy} onClick={() => void run(desktop ? "System audio" : "Tab audio", (a) => a.useSystem())}>
            {desktop ? "Capture system audio" : "Share a tab"}
          </Button>
        </Stack>
      )}
      {active && (
        <Alert variant="light" color="gray" radius={0} title="Listening">
          <Group justify="space-between">
            <Text size="sm">{active}</Text>
            <Button
              size="xs"
              variant="subtle"
              onClick={() => {
                audio?.stop();
                setActive(null);
              }}
            >
              Stop
            </Button>
          </Group>
        </Alert>
      )}
      {audio && (
        <Text size="xs" c="dimmed">
          {audio.ctx.sampleRate} Hz · {audio.stats.shared ? "shared memory (lowest latency)" : "message passing (no cross-origin isolation)"}
        </Text>
      )}
    </Stack>
  );
}
