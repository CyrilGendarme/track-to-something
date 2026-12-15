import { ActionIcon, Button, Grid, Group, Paper, ScrollArea, Stack, Tabs, Text, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { PRESETS, type AnimationModel } from "@tts/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { MdFiberManualRecord, MdFullscreen, MdStop } from "react-icons/md";
import { AudioPipeline, type PipelineStats } from "../audio/AudioPipeline";
import { Visualizer, type FrameStats } from "../render/Visualizer";
import { loadActiveId, loadUserModels, saveActiveId, saveUserModels } from "../state/models";
import { BackgroundPanel } from "./BackgroundPanel";
import { InputPanel } from "./InputPanel";
import { ModelPanel } from "./ModelPanel";
import { OutputsPanel } from "./OutputsPanel";
import { SignalsPanel } from "./SignalsPanel";

export function Studio() {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [audio, setAudio] = useState<AudioPipeline | null>(null);
  const [viz, setViz] = useState<Visualizer | null>(null);
  const [frameStats, setFrameStats] = useState<FrameStats>({ fps: 0, frameMs: 0 });
  const [audioStats, setAudioStats] = useState<PipelineStats | null>(null);
  const [userModels, setUserModels] = useState<AnimationModel[]>(loadUserModels);
  const [activeId, setActiveId] = useState(loadActiveId);
  const [recording, setRecording] = useState(false);
  const [dragging, setDragging] = useState(false);
  const allModels = [...PRESETS, ...userModels];
  const model = allModels.find((m) => m.id === activeId) ?? PRESETS[0];

  // Visualizer runs from the start (generated background, no audio until a source is picked).
  useEffect(() => {
    if (!canvasRef.current) return;
    let v: Visualizer;
    try {
      v = new Visualizer(canvasRef.current, null, model);
    } catch (e) {
      notifications.show({ color: "red", title: "Graphics", message: String((e as Error).message) });
      return;
    }
    v.onStats = setFrameStats;
    v.start();
    setViz(v);
    return () => v.dispose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    viz?.setModel(model);
  }, [viz, model]);

  /** Creates the audio pipeline on first use (needs a user gesture) and re-binds the visualizer. */
  const ensureAudio = useCallback(async (): Promise<AudioPipeline> => {
    if (audio) return audio;
    const a = await AudioPipeline.create();
    a.subscribeStats(setAudioStats);
    setAudio(a);
    if (viz) viz.audio = a;
    return a;
  }, [audio, viz]);

  const updateModel = (m: AnimationModel) => {
    const next = userModels.some((u) => u.id === m.id) ? userModels.map((u) => (u.id === m.id ? m : u)) : [...userModels, m];
    setUserModels(next);
    saveUserModels(next);
    selectModel(m.id);
  };
  const deleteModel = (id: string) => {
    const next = userModels.filter((u) => u.id !== id);
    setUserModels(next);
    saveUserModels(next);
    selectModel(PRESETS[0].id);
  };
  const selectModel = (id: string) => {
    setActiveId(id);
    saveActiveId(id);
  };

  const onDrop = async (files: FileList | null) => {
    setDragging(false);
    const f = files?.[0];
    if (!f || !viz) return;
    try {
      if (f.type.startsWith("image/")) await viz.setImage(f);
      else if (f.type.startsWith("video/")) await viz.setVideo(f);
      else if (f.type.startsWith("audio/")) await (await ensureAudio()).useFile(f);
      else throw new Error(`Unsupported file: ${f.name}`);
    } catch (e) {
      notifications.show({ color: "red", message: String((e as Error).message) });
    }
  };

  const toggleRecord = async () => {
    if (!viz) return;
    if (!viz.recording) {
      viz.startRecording();
      setRecording(true);
      return;
    }
    const blob = await viz.stopRecording();
    setRecording(false);
    if (!blob) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `track-to-something-${new Date().toISOString().replace(/[:.]/g, "-")}.${blob.type.includes("mp4") ? "mp4" : "webm"}`;
    a.click();
  };

  return (
    <Grid gutter="md">
      <Grid.Col span={{ base: 12, lg: 7 }}>
        <Stack gap="sm">
          <div
            ref={stageRef}
            className="tts-stage"
            data-dragging={dragging}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              void onDrop(e.dataTransfer.files);
            }}
            onDoubleClick={() => stageRef.current?.requestFullscreen()}
          >
            <canvas ref={canvasRef} aria-label="Visual preview" />
            <div className="tts-stage__hud" aria-hidden>
              <span>{frameStats.fps.toFixed(0)} fps</span>
              <span>{frameStats.frameMs.toFixed(1)} ms/frame</span>
              {audioStats && <span>analysis {(audioStats.cpu * 100).toFixed(1)} % CPU</span>}
              {recording && <span style={{ background: "#C4142F" }}>● REC</span>}
            </div>
          </div>
          <Group justify="space-between">
            <Text size="xs" c="dimmed">
              Drop an image, a video or a track on the preview. Double-click for fullscreen.
            </Text>
            <Group gap="xs">
              <Tooltip label={recording ? "Stop and save the recording" : "Record the visuals (and file audio)"}>
                <Button size="xs" variant={recording ? "filled" : "default"} leftSection={recording ? <MdStop /> : <MdFiberManualRecord />} onClick={() => void toggleRecord()}>
                  {recording ? "Stop" : "Record"}
                </Button>
              </Tooltip>
              <Tooltip label="Fullscreen">
                <ActionIcon variant="default" size="lg" aria-label="Fullscreen" onClick={() => stageRef.current?.requestFullscreen()}>
                  <MdFullscreen />
                </ActionIcon>
              </Tooltip>
            </Group>
          </Group>
          <Paper p="sm" withBorder>
            <SignalsPanel audio={audio} stats={audioStats} />
          </Paper>
        </Stack>
      </Grid.Col>
      <Grid.Col span={{ base: 12, lg: 5 }}>
        <Paper withBorder>
          <Tabs defaultValue="input" keepMounted={false}>
            <Tabs.List grow>
              <Tabs.Tab value="input">Input</Tabs.Tab>
              <Tabs.Tab value="background">Background</Tabs.Tab>
              <Tabs.Tab value="model">Animation</Tabs.Tab>
              <Tabs.Tab value="outputs">Outputs</Tabs.Tab>
            </Tabs.List>
            <ScrollArea.Autosize mah="calc(100vh - 180px)" type="auto">
              <Stack p="md">
                <Tabs.Panel value="input">
                  <InputPanel ensureAudio={ensureAudio} audio={audio} />
                </Tabs.Panel>
                <Tabs.Panel value="background">{viz && <BackgroundPanel viz={viz} />}</Tabs.Panel>
                <Tabs.Panel value="model">
                  <ModelPanel models={allModels} model={model} onSelect={selectModel} onChange={updateModel} onDelete={deleteModel} runner={viz?.runner ?? null} />
                </Tabs.Panel>
                <Tabs.Panel value="outputs">{viz && <OutputsPanel viz={viz} />}</Tabs.Panel>
              </Stack>
            </ScrollArea.Autosize>
          </Tabs>
        </Paper>
      </Grid.Col>
    </Grid>
  );
}
