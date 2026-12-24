<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  The podium (ADR-028, docs/brand/preview/podium.html): the only celebration in the product. Two follow spots search
  the dark stage while the third and the second place rise; then the first one, still unlit, and both lights land on
  the winner. Only then does its block turn amber. Everybody else in the top ten comes last.
  Each place is spoken as it appears. With reduced motion everything is there from the start, lights included.
-->
<script lang="ts">
  import { prefersStill, QUIZ_PODIUM_CUES as CUES } from "@pptaken/realtime/quiz-motion";
  import type { QuizStandingView } from "@pptaken/realtime/quiz-protocol";
  import { formatQuizNumber, quizPodium } from "@pptaken/realtime/quiz-text";
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { onMount } from "svelte";
  import { prefs, t } from "../lib/state.svelte";

  interface Props {
    title: string;
    standings: QuizStandingView[];
    playerCount: number;
    total: number;
  }

  let { title, standings, playerCount, total }: Props = $props();

  const ORDER = ["third", "second", "first", "light", "rest"] as const;
  /** Where the two lights point while they search, in degrees; the last one is the winner. */
  const SWEEP = [
    [-24, 20],
    [6, -16],
    [-20, 24],
    [14, -4],
    [-8, 18],
  ];
  const AIM = [16.5, -16.5];
  const still = prefersStill(window);
  /** How many cues have passed. */
  let cue = $state(still ? ORDER.length : 0);
  let sweep = $state(0);

  const places = $derived(quizPodium(standings));
  const rest = $derived(standings.slice(3));
  const lit = $derived(cue >= 4);
  const angles = $derived(lit ? AIM : (SWEEP[sweep % SWEEP.length] ?? AIM));
  const num = (n: number) => formatQuizNumber(n, prefs.locale);
  const people = $derived(playerCount === 1 ? t("quizzes.playerOne") : t("quizzes.playerCount", { n: num(playerCount) }));
  const questions = $derived(total === 1 ? t("quizzes.questionOne") : t("quizzes.questionCount", { n: total }));
  /** 3rd place shows at the first cue, 2nd at the second, 1st at the third. */
  const shown = (place: number) => cue >= 4 - place;

  const spoken = $derived.by(() => {
    const at = cue >= 3 ? 1 : 3 - cue + 1;
    const player = standings[at - 1];
    if (!player || at > 3) return "";
    const key = at === 1 ? "quizScreen.first" : at === 2 ? "quizScreen.second" : "quizScreen.third";
    return t(key, { name: player.name, n: num(player.score) });
  });

  onMount(() => {
    if (still) return;
    const timers = ORDER.map((name, i) => setTimeout(() => (cue = i + 1), CUES[name]));
    const search = setInterval(() => {
      if (lit) clearInterval(search);
      else sweep += 1;
    }, 850);
    return () => {
      timers.forEach(clearTimeout);
      clearInterval(search);
    };
  });
</script>

<section class="qs qs--podium" data-lit={lit}>
  <div class="qs-beams" aria-hidden="true">
    <i style:--turn="{angles[0]}deg"></i><i style:--turn="{angles[1]}deg"></i>
  </div>
  <header class="qs-head">
    <div>
      <p class="qs-eyebrow">{t("quizzes.finalRanking")}</p>
      <h1 class="qs-title">{softBreaks(title || t("quizzes.pageTitle"))}</h1>
    </div>
    <p class="qs-late">{people} · {questions}</p>
  </header>
  <p class="ppt-sr-only" role="status" aria-live="polite">{spoken}</p>

  {#if standings.length === 0}
    <p class="qs-text qs-nobody">{t("quizScreen.noPlayers")}</p>
  {:else}
    <ol class="qs-podium">
      {#each places as { place, player } (place)}
        <li class="qs-place" data-place={place} data-shown={shown(place)} data-empty={player === null}>
          {#if player}
            <span class="qs-place__name">{softBreaks(player.name)}</span>
            <span class="qs-place__score">{num(player.score)} {t("quizScreen.pts")}</span>
            <span class="qs-place__block">{place}</span>
          {/if}
        </li>
      {/each}
    </ol>
    <div class="qs-rest" data-shown={cue >= 5}>
      {#if rest.length > 0}
        <ol start="4">
          {#each rest as s (s.rank)}
            <li><span>{s.rank}</span><span>{softBreaks(s.name)}</span><span>{num(s.score)}</span></li>
          {/each}
        </ol>
      {:else}<p>{t("quizScreen.thanks")}</p>{/if}
    </div>
  {/if}
</section>
