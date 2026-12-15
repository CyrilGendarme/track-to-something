import { List, Stack, Text, Title } from "@mantine/core";

/** App-specific credits shown above "More from Popuri". */
export function CreditsExtra() {
  return (
    <Stack gap="xs">
      <Title order={2}>This app</Title>
      <Text c="dimmed">Live audio analysis (three tiers, BPM consensus, key) driving a WebGL2 effect chain. Everything runs on your device: no audio leaves it.</Text>
      <List size="sm" c="dimmed">
        <List.Item>Beat tracking after D. Ellis, “Beat Tracking by Dynamic Programming” (2007); key profiles by Krumhansl &amp; Kessler.</List.Item>
        <List.Item>Fonts: Staatliches and DM Sans (SIL Open Font License).</List.Item>
        <List.Item>Built with React, Mantine, Vite, Electron and Expo.</List.Item>
      </List>
    </Stack>
  );
}
