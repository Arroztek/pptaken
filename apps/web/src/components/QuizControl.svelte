<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  The presenter's live control (ADR-028): what is happening, and one main button that always does the next thing.
  The button is the same element in every phase, so Enter or Space on it runs the whole quiz. While a question is
  open the right answer is not here (this laptop may be on the projector); it shows once the question closes.
-->
<script lang="ts">
  import type { QuizHostActions, QuizHostState } from "@pptaken/realtime/quiz-host";
  import { formatQuizNumber, quizNextAction, quizShares, type QuizStepAction } from "@pptaken/realtime/quiz-text";
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { Button, Icon } from "@pptaken/ui";
  import { prefs, t } from "../lib/state.svelte";
  import type { Key } from "../lib/translate";
  import QuizKey from "./QuizKey.svelte";

  interface Props {
    host: QuizHostState;
    actions: QuizHostActions;
    /** Complete questions in the editor (lobby only). */
    ready: number;
    /** Runs before the start: saves what is still being written. */
    beforeStart: () => Promise<boolean>;
    screenHref: string;
  }

  let { host, actions, ready, beforeStart, screenHref }: Props = $props();

  const LABELS: Record<QuizStepAction, Key> = {
    start: "quizzes.start",
    close: "quizzes.close",
    scores: "quizzes.showScores",
    podium: "quizzes.showPodium",
    question: "quizzes.nextQuestion",
    none: "quizzes.again",
  };

  const room = $derived(host.room);
  const action = $derived(room ? quizNextAction(room) : "none");
  const reading = $derived(host.timing?.moment === "ready");
  const blocked = $derived(host.moving || reading || (action === "start" && ready === 0));
  const shares = $derived(quizShares(room?.distribution ?? []));
  const num = (n: number) => formatQuizNumber(n, prefs.locale);
  const people = $derived(room?.playerCount === 1 ? t("quizzes.playerOne") : t("quizzes.playerCount", { n: num(room?.playerCount ?? 0) }));

  async function go() {
    if (blocked) return;
    if (action === "none") return actions.reset();
    if (action === "start" && !(await beforeStart())) return;
    await actions.next();
  }

  function rightText(): string {
    const q = room?.question;
    const right = q?.correct == null ? 0 : (room?.distribution?.[q.correct] ?? 0);
    return right === 0 ? t("quizzes.gotItNone") : t("quizzes.gotIt", { n: num(right), total: num(room?.playerCount ?? 0) });
  }
</script>

{#if room}
  <section class="qc ppt-card" data-phase={room.phase} aria-label={t("quizzes.controlLabel")} data-testid="quiz-control">
    <div class="qc__body">
      {#if room.phase === "lobby"}
        <h2 class="qc__title">{t("quizzes.lobbyTitle")}</h2>
        <p class="qc__text" role="status">
          {ready === 1 ? t("quizzes.questionOne") : t("quizzes.questionCount", { n: ready })} · {people}
        </p>
        {#if ready === 0}<p class="qc__text">{t("quizzes.lobbyNoQuestions")}</p>
        {:else if room.playerCount === 0}<p class="qc__text">{t("quizzes.lobbyNobody")}</p>{/if}
      {:else if room.phase === "podium"}
        <h2 class="qc__title">{t("quizzes.finalRanking")}</h2>
        <p class="qc__text">{t("quizzes.podiumDone")}</p>
      {:else}
        <p class="ppt-eyebrow">{t("quizzes.questionOf", { n: room.index + 1, total: room.total })}</p>
        <h2 class="qc__title">{room.phase === "scores" ? t("quizzes.topFive") : softBreaks(room.question?.text ?? "")}</h2>
      {/if}

      {#if room.question && (room.phase === "question" || room.phase === "reveal")}
        <ul class="qc__options">
          {#each room.question.options as option, i}
            {@const correct = room.question.correct === i}
            <li class="qc__option" data-i={i} data-correct={correct} data-dim={room.phase === "reveal" && !correct}>
              <QuizKey index={i} />
              <span class="qc__option-text">{softBreaks(option)}</span>
              {#if correct}<span class="qc__right"><Icon name="check-circle" size={18} />{t("quizzes.correct")}</span>{/if}
              {#if room.distribution}<span class="qc__share">{num(room.distribution[i] ?? 0)}<span class="ppt-sr-only"> ({shares[i]} %)</span></span>{/if}
            </li>
          {/each}
        </ul>
        {#if room.phase === "question"}
          <p class="qc__status">
            {#if reading}{t("quizzes.getReady", { n: host.timing?.seconds ?? 0 })}
            {:else}
              <span class="qc__time" role="timer" aria-label={t("quizzes.secondsLeftLong", { n: host.timing?.seconds ?? 0 })}>
                <Icon name="timer" size={18} />{host.timing?.moment === "over" ? t("quizzes.timeUp") : t("quizzes.secondsLeft", { n: host.timing?.seconds ?? 0 })}
              </span>
              <span>{t("quizzes.answered", { n: num(room.answered), total: num(room.playerCount) })}</span>
            {/if}
          </p>
          <p class="qc__text">{t("quizzes.closesAlone")}</p>
        {:else}
          <p class="qc__status" role="status">{rightText()}</p>
        {/if}
      {:else if room.standings.length > 0}
        <ol class="qc__board">
          {#each room.standings as s (s.rank)}
            <li><span class="qc__rank">{s.rank}</span><span class="qc__name">{softBreaks(s.name)}</span><span class="qc__score">{num(s.score)}</span></li>
          {/each}
        </ol>
      {/if}
    </div>

    <div class="qc__actions">
      <Button variant="primary" size="lg" icon={action === "none" ? "arrow-u-up-left" : undefined} iconEnd={action === "none" ? undefined : "arrow-right"}
        class="qc__next" aria-disabled={blocked} aria-busy={host.moving} onclick={go}>{t(LABELS[action])}</Button>
      <Button variant={room.phase === "lobby" ? "secondary" : "ghost"} icon="desktop" href={screenHref} target="_blank"
        >{t("quizzes.openScreen")}<span class="ppt-sr-only"> {t("deck.newTab")}</span></Button>
    </div>
  </section>
{/if}
