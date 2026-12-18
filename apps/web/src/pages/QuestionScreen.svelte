<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  /questions/<id>/screen: the room view (ADR-027) for someone presenting with another tool. Put this window on the
  projector; the questions page decides what it shows (the join card or one question), through the same overlay the
  PPTaken player uses. While nothing is chosen it shows a calm idle screen; the few controls hide in full screen.
-->
<script lang="ts">
  import { startScreen } from "@pptaken/realtime/qa-screen";
  import { qaLabels } from "@pptaken/realtime/qa-i18n";
  import { createScreenView } from "@pptaken/realtime/qa-screen-view";
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { Button } from "@pptaken/ui";
  import { listQuestions, loadQr } from "../lib/questions";
  import { questionsIdOf } from "../lib/router";
  import { prefs, route, t } from "../lib/state.svelte";

  const id = $derived(questionsIdOf(route.path) ?? "");
  const labels = $derived(qaLabels(prefs.locale));
  let stage: HTMLDivElement | undefined = $state();
  let showing = $state(false);
  let title = $state("");
  let gone = $state(false);
  let full = $state(false);

  $effect(() => {
    const sessionId = id;
    const mount = stage;
    const qaText = labels;
    if (!mount) return;
    let stopped = false;
    let controller: { stop(): void } | null = null;
    gone = false;
    listQuestions()
      .then((all) => {
        const found = all.find((s) => s.id === sessionId);
        title = found ? found.title || found.deckTitle || "" : "";
        gone = !found;
      })
      .catch(() => undefined);
    loadQr()
      .catch(() => () => [] as boolean[][])
      .then((qr) => {
        if (stopped) return;
        const view = createScreenView({ doc: document, mount, labels: qaText, qr });
        controller = startScreen({
          sessionId,
          render: (state) => {
            showing = state !== null;
            view(state);
          },
        });
      });
    return () => {
      stopped = true;
      controller?.stop();
      showing = false;
      mount.replaceChildren();
    };
  });

  $effect(() => {
    const sync = () => (full = document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  });

  function fullscreen() {
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }
</script>

<div class="qa-room" data-testid="qa-room" data-showing={showing}>
  <div class="qa-room__idle" aria-hidden={showing}>
    <p class="qa-room__eyebrow">{labels.questions}</p>
    {#if title}<h1 class="qa-room__title">{softBreaks(title)}</h1>{:else}<h1 class="ppt-sr-only">{t("questions.pageTitle")}</h1>{/if}
    {#if !showing}
      <p class="qa-room__text">{gone ? t("questions.screenNotOpen") : t("questions.screenIdleTitle")}</p>
    {/if}
  </div>
  <div bind:this={stage}></div>
  {#if !full}
    <div class="qa-room__controls">
      <p class="qa-room__hint">{showing || gone ? "" : `${t("questions.screenIdleText")} `}{t("questions.screenHint")}</p>
      <Button size="sm" variant="secondary" onclick={fullscreen}>{t("questions.fullscreen")}</Button>
      <Button size="sm" variant="ghost" href="/questions/{encodeURIComponent(id)}">{t("questions.back")}</Button>
    </div>
  {/if}
</div>
