<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  The scores after a question, on the projector: first the board as it was, so the room finds its names; then the
  points arrive and the rows slide to their new places. The bar behind a row is its score next to the leader's.
  With reduced motion, the final board at once.
-->
<script lang="ts">
  import { countUp, prefersStill, QUIZ_SCORES_HOLD_MS, QUIZ_SCORES_MOVE_MS } from "@pptaken/realtime/quiz-motion";
  import type { QuizStandingView } from "@pptaken/realtime/quiz-protocol";
  import { formatQuizNumber, quizBoardBefore, quizMovement } from "@pptaken/realtime/quiz-text";
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { cubicInOut } from "svelte/easing";
  import { flip } from "svelte/animate";
  import { prefs, t } from "../lib/state.svelte";

  let { standings }: { standings: QuizStandingView[] } = $props();

  const still = prefersStill(window);
  let moved = $state(still);
  /** 0 to 100: how much of the last question's points has been added. */
  let part = $state(still ? 100 : 0);
  const num = (n: number) => formatQuizNumber(n, prefs.locale);
  const rows = $derived(moved ? standings : quizBoardBefore(standings));
  const best = $derived(Math.max(1, ...standings.map((s) => s.score)));
  const scoreOf = (s: QuizStandingView) => s.score - (moved ? s.gained : 0) + Math.round((s.gained * part) / 100);

  $effect(() => {
    if (still) return;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      moved = true;
      stop = countUp(window, 0, 100, QUIZ_SCORES_MOVE_MS, (n) => (part = n));
    }, QUIZ_SCORES_HOLD_MS);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  });
</script>

<h1 class="qs-title">{t("quizScreen.scores")}</h1>
<ol class="qs-board">
  {#each rows as s (s.name)}
    {@const move = quizMovement(s)}
    <li class="qs-row" data-first={moved && s.rank === 1} animate:flip={{ duration: still ? 0 : QUIZ_SCORES_MOVE_MS, easing: cubicInOut }}>
      <span class="qs-row__bar" style:--share={scoreOf(s) / best} aria-hidden="true"></span>
      <span class="qs-row__rank">{moved ? s.rank : (s.previousRank ?? "")}</span>
      <span class="qs-row__name">{softBreaks(s.name)}</span>
      <span class="qs-row__move" data-dir={move === null || move === 0 ? "none" : move > 0 ? "up" : "down"}>
        {#if moved && move !== null}
          <span aria-hidden="true">{move > 0 ? `▲ ${move}` : move < 0 ? `▼ ${-move}` : "="}</span>
          <span class="ppt-sr-only">{move > 0 ? t("quizScreen.movedUp", { n: move }) : move < 0 ? t("quizScreen.movedDown", { n: -move }) : t("quizScreen.movedNone")}</span>
        {/if}
      </span>
      <span class="qs-row__gained">{moved && s.gained > 0 ? `+${num(s.gained)}` : ""}</span>
      <span class="qs-row__score">{num(scoreOf(s))}</span>
    </li>
  {/each}
</ol>
{#if standings.length === 0}<p class="qs-text">{t("quizScreen.noPlayers")}</p>{/if}
