import { AppShell, Badge, Burger, Group, MantineProvider, Text, Title, UnstyledButton } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { Notifications } from "@mantine/notifications";
import { cssVariablesResolver, mantineTheme, PopuriCredits, PopuriSplash } from "@popuri/kit/web";
import { useEffect, useState } from "react";
import { CreditsExtra } from "./components/CreditsExtra";
import { Studio } from "./components/Studio";
import { desktop } from "./desktop";

type Page = "studio" | "credits";

function pageFromHash(): Page {
  return location.hash === "#/credits" ? "credits" : "studio";
}

export default function App() {
  const [page, setPage] = useState<Page>(pageFromHash);
  const [ready, setReady] = useState(false);
  const [opened, { toggle, close }] = useDisclosure(false);

  useEffect(() => {
    const onHash = () => setPage(pageFromHash());
    addEventListener("hashchange", onHash);
    // Ready once fonts are in (the Studio mounts underneath the splash meanwhile).
    void document.fonts.ready.then(() => setReady(true));
    return () => removeEventListener("hashchange", onHash);
  }, []);

  const go = (p: Page) => {
    location.hash = p === "credits" ? "#/credits" : "#/";
    close();
  };

  const nav = (
    <>
      {(["studio", "credits"] as const).map((p) => (
        <UnstyledButton key={p} onClick={() => go(p)} aria-current={page === p ? "page" : undefined} px="sm" py={6} style={{ fontFamily: "Staatliches", letterSpacing: "0.1em", color: page === p ? "#fff" : "var(--mantine-color-dimmed)", borderBottom: page === p ? "2px solid #C4142F" : "2px solid transparent" }}>
          {p === "studio" ? "Studio" : "Credits"}
        </UnstyledButton>
      ))}
    </>
  );

  return (
    <MantineProvider theme={mantineTheme} cssVariablesResolver={cssVariablesResolver} defaultColorScheme="dark" forceColorScheme="dark">
      <Notifications position="bottom-right" />
      <PopuriSplash appName="Track to Something" appId="track-to-something" ready={ready} />
      <AppShell header={{ height: 56 }} navbar={{ width: 200, breakpoint: "sm", collapsed: { desktop: true, mobile: !opened } }} padding="md">
        <AppShell.Header px="md">
          <Group h="100%" justify="space-between" wrap="nowrap">
            <Group gap="sm" wrap="nowrap">
              <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" aria-label="Menu" />
              <Title order={1} size="h3" style={{ whiteSpace: "nowrap" }}>
                Track to <span style={{ color: "#C4142F" }}>Something</span>
              </Title>
              {desktop && (
                <Badge variant="outline" color="gray" radius={0} visibleFrom="sm">
                  Desktop
                </Badge>
              )}
            </Group>
            <Group gap={4} visibleFrom="sm">
              {nav}
            </Group>
            <Text size="xs" c="dimmed" visibleFrom="md">
              by Popuri
            </Text>
          </Group>
        </AppShell.Header>
        <AppShell.Navbar p="md">{nav}</AppShell.Navbar>
        <AppShell.Main>
          {/* Studio stays mounted so audio and visuals keep running on the credits page. */}
          <div style={{ display: page === "studio" ? "block" : "none" }}>
            <Studio />
          </div>
          {page === "credits" && (
            <PopuriCredits currentAppId="track-to-something" openLink={desktop ? (url) => desktop!.openExternal(url) : undefined}>
              <CreditsExtra />
            </PopuriCredits>
          )}
        </AppShell.Main>
      </AppShell>
    </MantineProvider>
  );
}
