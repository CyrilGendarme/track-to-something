import { Button, FileButton, Group, SimpleGrid, Stack, Text, UnstyledButton } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { GENERATED_PATTERNS, type GeneratedPattern } from "@tts/visuals";
import { useState } from "react";
import { MdImage, MdVideocam, MdMovie } from "react-icons/md";
import type { Visualizer } from "../render/Visualizer";

const SWATCH: Record<GeneratedPattern, string> = {
  plasma: "radial-gradient(circle at 30% 30%, #c4142f, #3b0a5e 60%, #111)",
  gradient: "linear-gradient(135deg, #2a0710, #da1f3b)",
  tunnel: "repeating-radial-gradient(circle, #c4142f 0 6px, #111 6px 14px)",
  nebula: "radial-gradient(circle at 70% 40%, #ea4a61 0, #401018 35%, #111 70%)",
};

export function BackgroundPanel({ viz }: { viz: Visualizer }) {
  const [current, setCurrent] = useState<string>("plasma");

  const guard = async (label: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
      setCurrent(label);
    } catch (e) {
      notifications.show({ color: "red", title: "Background", message: String((e as Error).message ?? e) });
    }
  };

  return (
    <Stack gap="md">
      <Text size="sm" fw={700}>
        Generated
      </Text>
      <SimpleGrid cols={4} spacing="xs">
        {GENERATED_PATTERNS.map((p) => (
          <UnstyledButton key={p.id} onClick={() => void guard(p.id, () => viz.setPattern(p.id))} aria-pressed={current === p.id}>
            <div style={{ height: 56, background: SWATCH[p.id], outline: current === p.id ? "2px solid #C4142F" : "1px solid #2E2E2E", outlineOffset: -1 }} />
            <Text size="xs" ta="center" mt={4} c={current === p.id ? "white" : "dimmed"}>
              {p.label}
            </Text>
          </UnstyledButton>
        ))}
      </SimpleGrid>
      <Text size="sm" fw={700}>
        Your own
      </Text>
      <Group grow>
        <FileButton accept="image/*" onChange={(f) => f && void guard(`image:${f.name}`, () => viz.setImage(f))}>
          {(props) => (
            <Button {...props} variant="default" leftSection={<MdImage />}>
              Image
            </Button>
          )}
        </FileButton>
        <FileButton accept="video/*" onChange={(f) => f && void guard(`video:${f.name}`, () => viz.setVideo(f))}>
          {(props) => (
            <Button {...props} variant="default" leftSection={<MdMovie />}>
              Video
            </Button>
          )}
        </FileButton>
        <Button
          variant="default"
          leftSection={<MdVideocam />}
          onClick={() => void guard("camera", async () => viz.setVideo(await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } })))}
        >
          Camera
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        {current.includes(":") ? `Using ${current.split(":")[1]}` : current === "camera" ? "Using the camera" : "Generated backgrounds follow the detected key's colour."} Images and videos are cropped to fill the frame.
      </Text>
    </Stack>
  );
}
