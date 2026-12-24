<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  /quiz/<id>/screen: what the room sees (ADR-028). Put this window on the projector: it follows the quiz by itself.
  It can also run it, for someone with a single screen: space, the right arrow, Page Down or a clicker do what the
  presenter's main button does. Always the dark theme, like the other projector views. The controls hide in full
  screen.
-->
<script lang="ts">
  import { type QuizHostActions, type QuizHostState, startQuizHost } from "@pptaken/realtime/quiz-host";
  import { Button } from "@pptaken/ui";
  import QuizStage from "../components/QuizStage.svelte";
  import { loadQr, qrPath } from "../lib/questions";
  import { quizIdOf } from "../lib/router";
  import { route, t } from "../lib/state.svelte";
  import "../quiz.css";

  const NEXT_KEYS = [" ", "ArrowRight", "PageDown", "Enter"];

  const id = $derived(quizIdOf(route.path) ?? "");
  let host = $state.raw<QuizHostState | null>(null);
  let actions = $state.raw<QuizHostActions | null>(null);
  let qr = $state<{ size: number; d: string } | null>(null);
  let full = $state(false);

  $effect(() => {
    const controller = startQuizHost({
      quizId: id,
      role: "screen",
      render: (state, next) => {
        host = state;
        actions = next;
      },
    });
    return () => controller.stop();
  });

  const joinUrl = $derived(host?.room?.joinUrl ?? "");
  $effect(() => {
    const url = joinUrl;
    if (!url) return;
    let cancelled = false;
    loadQr()
      .then((encode) => {
        if (!cancelled) qr = qrPath(encode(url));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    const sync = () => (full = document.fullscreenElement !== null);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  });

  function onkeydown(event: KeyboardEvent) {
    if (!NEXT_KEYS.includes(event.key) || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    // On a button or a link, the key belongs to it.
    if ((event.target as Element | null)?.closest?.("button, a, input")) return;
    const room = host?.room;
    // An early press must not start an empty quiz in front of the room.
    if (!room || (room.phase === "lobby" && (room.playerCount === 0 || room.total === 0))) return;
    event.preventDefault();
    void actions?.next();
  }

  function fullscreen(event: MouseEvent) {
    // Otherwise the next press of the space bar would land on this button.
    (event.currentTarget as HTMLElement).blur();
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  }
</script>

<svelte:window {onkeydown} />

<div class="qs-room" data-theme="dark" data-full={full} data-testid="quiz-screen">
  <div class="qs-frame">
    {#if host?.phase === "ended"}
      <div class="qs qs--message"><h1 class="qs-title">{t("quizScreen.goneText")}</h1></div>
    {:else if host?.phase === "error"}
      <div class="qs qs--message"><h1 class="qs-title">{t("quizzes.loadError")}</h1></div>
    {:else if host?.room}
      <QuizStage room={host.room} timing={host.timing} {qr} />
    {:else}
      <div class="qs qs--message"><p class="qs-text">{t("quizScreen.connecting")}</p></div>
    {/if}
  </div>
  {#if !full}
    <div class="qs-controls">
      <p class="qs-controls__hint">{t("quizScreen.hint")}</p>
      <Button size="sm" variant="secondary" onclick={fullscreen}>{t("quizScreen.fullscreen")}</Button>
      <Button size="sm" variant="ghost" icon="arrow-left" href={host?.phase === "ended" ? "/quiz" : `/quiz/${encodeURIComponent(id)}`}>{t("quizzes.back")}</Button>
    </div>
  {/if}
</div>
