<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  The quiz on the projector (ADR-028), one phase at a time: the lobby, the question (first to read, then to answer),
  what the room answered, the scores and the podium. Everything is sized from the frame, to be read from the back
  of a room. The question and its options keep their place from the first second to the result: only what changes
  moves. The row of seats is the house: one per player, lit as each one answers.
-->
<script lang="ts">
  import type { QuizRoomState } from "@pptaken/realtime/quiz-protocol";
  import { prefersStill } from "@pptaken/realtime/quiz-motion";
  import { formatQuizNumber, quizLetter, quizShape, quizShares, type QuizTiming } from "@pptaken/realtime/quiz-text";
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { Icon } from "@pptaken/ui";
  import { flip } from "svelte/animate";
  import { shortUrl } from "../lib/questions";
  import { prefs, t } from "../lib/state.svelte";
  import QuizBoard from "./QuizBoard.svelte";
  import QuizKey from "./QuizKey.svelte";
  import QuizPodium from "./QuizPodium.svelte";

  interface Props {
    room: QuizRoomState;
    timing: QuizTiming | null;
    qr: { size: number; d: string } | null;
  }

  let { room, timing, qr }: Props = $props();

  /** Above this many players a seat is too small to see: a bar instead. */
  const SEATS_MAX = 90;
  const still = prefersStill(window);
  const num = (n: number) => formatQuizNumber(n, prefs.locale);
  const url = $derived(shortUrl(room.joinUrl));
  const newest = $derived([...room.names].reverse());
  const shares = $derived(quizShares(room.distribution ?? []));
  const reading = $derived(timing?.moment === "ready");
  const people = $derived(room.playerCount === 1 ? t("quizzes.playerOne") : t("quizzes.playerCount", { n: num(room.playerCount) }));
  const question = $derived(room.question);
  const size = $derived.by(() => {
    const n = [...(question?.text ?? "")].length;
    return n > 130 ? "s" : n > 70 ? "m" : "l";
  });
  const right = $derived(question?.correct == null ? 0 : (room.distribution?.[question.correct] ?? 0));

  /** Read out once per phase; the countdown is not. */
  const spoken = $derived.by(() => {
    if (room.phase === "lobby") return `${t("quizScreen.scan")}. ${url}`;
    if (room.phase === "question") {
      const options = (question?.options ?? []).map((o, i) => `${quizLetter(i)}: ${o}`).join(". ");
      return reading ? `${t("quizScreen.ready")}. ${question?.text ?? ""}` : options;
    }
    if (room.phase === "reveal" && question?.correct != null) {
      return `${t("quizzes.correct")}: ${quizLetter(question.correct)}, ${question.options[question.correct] ?? ""}`;
    }
    const first = room.standings[0];
    return room.phase === "scores" && first ? t("quizScreen.leader", { name: first.name, n: num(first.score) }) : "";
  });

  /** The time bar runs by itself from where the question is when it opens. */
  function drain(node: HTMLElement, value: QuizTiming | null) {
    node.style.animationDuration = `${value?.totalMs ?? 0}ms`;
    node.style.animationDelay = `${(value?.leftMs ?? 0) - (value?.totalMs ?? 0)}ms`;
  }
</script>

<p class="ppt-sr-only" role="status" aria-live="polite">{spoken}</p>

{#if room.phase === "lobby"}
  <section class="qs qs--lobby">
    <div class="qs-lobby">
      <div class="qs-plate">
        {#if qr}
          <svg viewBox="0 0 {qr.size} {qr.size}" role="img" aria-label={t("quizScreen.qrLabel")} shape-rendering="crispEdges"><path d={qr.d} fill="#000" /></svg>
        {/if}
      </div>
      <div class="qs-invite">
        {#if room.title}<p class="qs-invite__quiz">{softBreaks(room.title)}</p>{/if}
        <h1 class="qs-invite__title">{t("quizScreen.scan")}</h1>
        <p class="qs-text">{t("quizScreen.orVisit")}</p>
        <p class="qs-invite__url">{#each url.split(/(?<=\/)/) as part, i}{#if i > 0}<wbr />{/if}{part}{/each}</p>
        <p class="qs-text">{t("quizScreen.noAccount")}</p>
      </div>
    </div>
    <div class="qs-house">
      <p class="qs-house__count"><b>{num(room.playerCount)}</b> {room.playerCount === 0 ? t("quizScreen.waitingFirst") : t("quizzes.peopleTitle").toLocaleLowerCase(prefs.locale)}</p>
      <ul class="qs-names">
        {#each newest as name (name)}
          <li animate:flip={{ duration: still ? 0 : 200 }}>{softBreaks(name)}</li>
        {/each}
      </ul>
    </div>
  </section>
{:else if room.phase === "podium"}
  <QuizPodium title={room.title} standings={room.standings} playerCount={room.playerCount} total={room.total} />
{:else}
  <section class="qs qs--{room.phase}">
    <header class="qs-head">
      <p class="qs-eyebrow">{t("quizzes.questionOf", { n: room.index + 1, total: room.total })}</p>
      <p class="qs-late">{t("quizScreen.lateJoin")} <b>{url}</b> · {people}</p>
    </header>

    {#if room.phase === "scores"}
      {#key room.step}<QuizBoard standings={room.standings} />{/key}
    {:else if question}
      <div class="qs-ask">
        <h1 class="qs-question" data-size={size}>{softBreaks(question.text)}</h1>
        {#if timing?.moment === "open" && timing.totalMs > 0}
          <p class="qs-clock" role="timer" data-low={timing.seconds <= 5} aria-label={t("quizzes.secondsLeftLong", { n: timing.seconds })}>
            {#key timing.seconds}<span>{timing.seconds}</span>{/key}
          </p>
        {:else if timing?.moment === "over"}
          <p class="qs-clock qs-clock--over">0</p>
        {/if}
      </div>
      <div class="qs-bar" aria-hidden="true">
        {#if timing?.moment === "open" && timing.totalMs > 0}<i use:drain={timing}></i>{/if}
      </div>

      <div class="qs-answers">
        {#if reading}
          <div class="qs-ready">
            <p>{t("quizScreen.ready")}</p>
            {#key Math.min(3, timing?.seconds ?? 0)}<b>{Math.min(3, timing?.seconds ?? 0)}</b>{/key}
          </div>
        {:else}
          <ul class="qs-options" data-closed={room.phase === "reveal"} data-count={question.options.length}>
            {#each question.options as option, i}
              {@const correct = question.correct === i}
              <li class="qs-option" data-i={i} data-correct={correct} data-long={[...option].length > 40}>
                {#if room.distribution}<span class="qs-option__fill" style:--share={(shares[i] ?? 0) / 100} aria-hidden="true"></span>{/if}
                <QuizKey index={i} />
                <span class="qs-option__text"><span class="ppt-sr-only">{quizLetter(i)}, {t(`quizzes.${quizShape(i)}`)}: </span>{softBreaks(option)}</span>
                {#if room.distribution}
                  <span class="qs-option__result">
                    <span class="qs-option__n">{num(room.distribution[i] ?? 0)}</span>
                    {#if correct}<span class="qs-option__right"><Icon name="check-circle" size="1.3em" />{t("quizzes.correct")}</span>{/if}
                  </span>
                {:else if correct}<span class="qs-option__right"><Icon name="check-circle" size="1.3em" />{t("quizzes.correct")}</span>{/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>

      <footer class="qs-foot">
        {#if room.phase === "reveal"}
          <p class="qs-foot__text">{right === 0 ? t("quizzes.gotItNone") : t("quizzes.gotIt", { n: num(right), total: num(room.playerCount) })}</p>
        {:else}
          <p class="qs-foot__text">{t("quizzes.answered", { n: num(room.answered), total: num(room.playerCount) })}</p>
          {#if room.playerCount <= SEATS_MAX}
            <div class="qs-seats" aria-hidden="true">
              {#each { length: room.playerCount } as _, i}<i data-lit={i < room.answered}></i>{/each}
            </div>
          {:else}
            <div class="qs-meter" aria-hidden="true"><i style:--share={room.answered / room.playerCount}></i></div>
          {/if}
        {/if}
      </footer>
    {/if}
  </section>
{/if}
