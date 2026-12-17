import { Alert, Badge, Button, Divider, Group, NumberInput, SegmentedControl, Select, Stack, Text, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { srtUrl } from "@tts/core";
import { useEffect, useState } from "react";
import { desktop, type DesktopOutputStatus } from "../desktop";
import { StreamEncoder } from "../render/StreamEncoder";
import type { Visualizer } from "../render/Visualizer";

const RESOLUTIONS = [
  { value: "1280x720", label: "720p" },
  { value: "1920x1080", label: "1080p" },
  { value: "3840x2160", label: "4K (preview / recording only)" },
];

export function OutputsPanel({ viz }: { viz: Visualizer }) {
  const [res, setRes] = useState(`${viz.engine.width}x${viz.engine.height}`);
  const [midiOuts, setMidiOuts] = useState<MIDIOutput[]>([]);
  const [midiId, setMidiId] = useState<string | null>(null);
  const [midiError, setMidiError] = useState<string | null>(null);

  useEffect(() => {
    if (!navigator.requestMIDIAccess) {
      setMidiError("Web MIDI is not available in this browser (use Chrome, Edge or the desktop app).");
      return;
    }
    navigator
      .requestMIDIAccess({ sysex: false })
      .then((access) => {
        const refresh = () => setMidiOuts([...access.outputs.values()]);
        refresh();
        access.onstatechange = refresh;
      })
      .catch((e) => setMidiError(String(e?.message ?? e)));
  }, []);

  return (
    <Stack gap="md">
      <Select
        label="Render resolution"
        description="Preview, fullscreen, recording and stream outputs"
        data={RESOLUTIONS}
        value={res}
        allowDeselect={false}
        onChange={(v) => {
          if (!v) return;
          setRes(v);
          const [w, h] = v.split("x").map(Number);
          viz.setResolution(w, h);
        }}
      />

      <Divider label="MIDI CC (MoshPro, Resolume, any app)" labelPosition="left" />
      {midiError ? (
        <Text size="sm" c="dimmed">
          {midiError}
        </Text>
      ) : (
        <>
          <Select
            label="MIDI output"
            placeholder={midiOuts.length ? "Off" : "No MIDI output found (on Windows, create one with loopMIDI)"}
            data={midiOuts.map((o) => ({ value: o.id, label: o.name ?? o.id }))}
            value={midiId}
            clearable
            onChange={(id) => {
              setMidiId(id);
              viz.setMidiOutput(midiOuts.find((o) => o.id === id) ?? null);
            }}
          />
          <Text size="xs" c="dimmed">
            Sends the model's “midi.channel.cc” targets (the Config A presets drive MoshPro's hue cycle, wobble, posterize and grain).
          </Text>
        </>
      )}

      {desktop ? <DesktopOutputs viz={viz} /> : (
        <Alert variant="light" color="gray" radius={0} title="More outputs in the desktop app">
          Spout / Syphon (feed OBS, Resolume, TouchDesigner), SRT and RTMP streaming, and DDP LED strips are available in the desktop app. Here you can record, go fullscreen and send MIDI.
        </Alert>
      )}
    </Stack>
  );
}

function DesktopOutputs({ viz }: { viz: Visualizer }) {
  const api = desktop!;
  const [status, setStatus] = useState<DesktopOutputStatus | null>(null);
  const [kind, setKind] = useState<"srt" | "rtmp">("srt");
  const [srtHost, setSrtHost] = useState("127.0.0.1");
  const [srtPort, setSrtPort] = useState<number>(9000);
  const [latency, setLatency] = useState<number>(80);
  const [rtmpUrl, setRtmpUrl] = useState("");
  const [ddpHost, setDdpHost] = useState("");
  const [pixels, setPixels] = useState<number>(300);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void api.outputs.status().then(setStatus);
  }, [api]);

  const act = async (fn: () => Promise<DesktopOutputStatus>) => {
    setBusy(true);
    try {
      setStatus(await fn());
    } catch (e) {
      notifications.show({ color: "red", title: "Output", message: String((e as Error).message ?? e) });
    } finally {
      setBusy(false);
    }
  };

  const startStream = () =>
    act(async () => {
      const w = viz.engine.width;
      const h = viz.engine.height;
      const enc = await StreamEncoder.create(kind, viz.canvas, w, h, 60);
      const url = kind === "srt" ? srtUrl(srtHost, srtPort, latency) : rtmpUrl;
      if (!url) throw new Error("Enter the RTMP URL (with stream key).");
      const s = await api.outputs.startStream({ kind, url, width: w, height: h, fps: 60, video: enc.mode, audio: kind === "rtmp" });
      viz.stream = enc;
      return s;
    });

  const stopStream = () =>
    act(async () => {
      viz.stream?.close();
      viz.stream = null;
      return api.outputs.stopStream();
    });

  return (
    <>
      <Divider label="Spout / Syphon (same machine)" labelPosition="left" />
      <Group justify="space-between">
        <Text size="sm">
          Sender “Track to Something”, {viz.engine.width}×{viz.engine.height} RGBA
        </Text>
        {status?.spout.running ? (
          <Button size="xs" color="red" loading={busy} onClick={() => void act(() => api.outputs.stopSpout())}>
            Stop
          </Button>
        ) : (
          <Button size="xs" loading={busy} disabled={!status?.spout.available} onClick={() => void act(() => api.outputs.startSpout({ name: "Track to Something", width: viz.engine.width, height: viz.engine.height }))}>
            Start
          </Button>
        )}
      </Group>
      {status && !status.spout.available && (
        <Text size="xs" c="dimmed">
          {status.spout.detail}
        </Text>
      )}

      <Divider label="Network stream (H.264)" labelPosition="left" />
      <SegmentedControl
        value={kind}
        onChange={(v) => setKind(v as "srt" | "rtmp")}
        data={[
          { value: "srt", label: "SRT (OBS, other machine)" },
          { value: "rtmp", label: "RTMP(S) (Twitch, YouTube)" },
        ]}
      />
      {kind === "srt" ? (
        <Group grow>
          <TextInput size="xs" label="Host" value={srtHost} onChange={(e) => setSrtHost(e.currentTarget.value)} />
          <NumberInput size="xs" label="Port" value={srtPort} onChange={(v) => setSrtPort(Number(v))} min={1} max={65535} />
          <NumberInput size="xs" label="Latency ms" value={latency} onChange={(v) => setLatency(Number(v))} min={20} max={2000} />
        </Group>
      ) : (
        <TextInput size="xs" label="Server URL + stream key" placeholder="rtmps://live.twitch.tv/app/<key>" value={rtmpUrl} onChange={(e) => setRtmpUrl(e.currentTarget.value)} />
      )}
      <Group justify="space-between">
        <Text size="xs" c="dimmed">
          {status?.ffmpeg.path ? `ffmpeg: ${status.ffmpeg.encoders.join(", ") || "software only"}` : "ffmpeg not found: install it or put ffmpeg next to the app."}
        </Text>
        {status?.stream.running ? (
          <Button size="xs" color="red" loading={busy} onClick={() => void stopStream()}>
            Stop stream
          </Button>
        ) : (
          <Button size="xs" loading={busy} disabled={!status?.ffmpeg.path} onClick={() => void startStream()}>
            Go live
          </Button>
        )}
      </Group>
      {status?.stream.running && (
        <Badge color="red" radius={0} variant="filled">
          {status.stream.kind?.toUpperCase()} live · {viz.stream?.mode === "h264" ? "WebCodecs H.264 (GPU)" : `ffmpeg ${status.stream.encoder}`}
        </Badge>
      )}

      <Divider label="LED strip (DDP: WLED, xLights, Pi agent)" labelPosition="left" />
      <Group grow align="end">
        <TextInput size="xs" label="Controller IP" placeholder="192.168.1.50" value={ddpHost} onChange={(e) => setDdpHost(e.currentTarget.value)} />
        <NumberInput size="xs" label="Pixels" value={pixels} onChange={(v) => setPixels(Number(v))} min={1} max={4096} />
        {status?.ddp.running ? (
          <Button
            size="xs"
            color="red"
            onClick={() =>
              void act(async () => {
                viz.enableLeds(null);
                return api.outputs.stopDdp();
              })
            }
          >
            Stop
          </Button>
        ) : (
          <Button
            size="xs"
            disabled={!ddpHost}
            onClick={() =>
              void act(async () => {
                const s = await api.outputs.startDdp({ host: ddpHost, pixels, fps: 40 });
                viz.enableLeds(pixels, 40);
                return s;
              })
            }
          >
            Start
          </Button>
        )}
      </Group>
    </>
  );
}
