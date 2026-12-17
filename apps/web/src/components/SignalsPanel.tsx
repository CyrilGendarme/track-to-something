import { Badge, Group, SimpleGrid, Stack, Text, Tooltip } from "@mantine/core";
import { EVENTS, SIGNALS } from "@tts/core";
import { useEffect, useRef } from "react";
import type { AudioPipeline, PipelineStats } from "../audio/AudioPipeline";

/** Live meters. Updated by its own rAF loop straight into the DOM (no React render per frame). */
export function SignalsPanel({ audio, stats }: { audio: AudioPipeline | null; stats: PipelineStats | null }) {
  const bars = useRef<(HTMLElement | null)[]>([]);
  const evs = useRef<(HTMLElement | null)[]>([]);
  const header = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!audio) return;
    let raf = 0;
    const last = new Uint32Array(EVENTS.length);
    const lit = new Float64Array(EVENTS.length);
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      const s = audio.signals;
      SIGNALS.forEach((def, i) => {
        const el = bars.current[i];
        if (!el) return;
        const v = s[i];
        if (def.min < 0) {
          const x = Math.max(-1, Math.min(1, v / def.max));
          el.style.width = `${Math.abs(x) * 50}%`;
          el.style.transform = x < 0 ? "translateX(-100%)" : "none";
        } else el.style.width = `${Math.max(0, Math.min(1, (v - def.min) / (def.max - def.min))) * 100}%`;
      });
      for (let i = 0; i < EVENTS.length; i++) {
        if (audio.events[i] !== last[i]) {
          last[i] = audio.events[i];
          lit[i] = t;
        }
        evs.current[i]?.setAttribute("data-on", String(t - lit[i] < 90));
      }
      if (header.current) {
        const bpm = s[21];
        header.current.textContent = `${bpm > 0 ? bpm.toFixed(1) : "--"} BPM · ${audio.key ?? "--"}`;
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [audio]);

  if (!audio) {
    return (
      <Text size="sm" c="dimmed">
        Pick an input (Input tab) to see the analysis live.
      </Text>
    );
  }

  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Text ff="Staatliches" size="lg" style={{ letterSpacing: "0.1em" }}>
          <span ref={header}>-- BPM</span>
        </Text>
        {stats?.bpmEstimates && (
          <Group gap={4}>
            {Object.entries(stats.bpmEstimates).map(([k, e]) => (
              <Tooltip key={k} label={`${k}: confidence ${(e.confidence * 100).toFixed(0)} %`}>
                <Badge variant="outline" color="gray" radius={0} size="sm">
                  {e.bpm ? e.bpm.toFixed(1) : "--"}
                </Badge>
              </Tooltip>
            ))}
          </Group>
        )}
      </Group>
      <Group gap={4}>
        {EVENTS.map((e, i) => (
          <span key={e.id} className="tts-event" ref={(el) => void (evs.current[i] = el)} title={e.description}>
            {e.label}
          </span>
        ))}
      </Group>
      <SimpleGrid cols={{ base: 2, sm: 3, md: 5 }} spacing={8} verticalSpacing={6}>
        {SIGNALS.map((s, i) => (
          <Tooltip key={s.id} label={`${s.description} (${s.tier})`} openDelay={400}>
            <div>
              <Text size="xs" c="dimmed" truncate>
                {s.label}
              </Text>
              <div className="tts-meter" data-bipolar={s.min < 0}>
                <i ref={(el) => void (bars.current[i] = el)} />
              </div>
            </div>
          </Tooltip>
        ))}
      </SimpleGrid>
    </Stack>
  );
}
