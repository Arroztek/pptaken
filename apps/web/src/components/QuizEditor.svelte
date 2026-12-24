<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  The questions of a quiz while it is in the lobby (ADR-028). One question is open at a time; the others are one
  line each, without their right answer (the laptop may be mirrored). Always four answer rows: the ones left empty
  are dropped. Changes save by themselves; a question that is not complete yet stays here and is left out.
  Keyboard: Enter goes to the next field, and from the last answer to a new question.
-->
<script lang="ts">
  import { quizLetter, quizShape } from "@pptaken/realtime/quiz-text";
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { Button, Icon, IconButton } from "@pptaken/ui";
  import { onDestroy, tick, untrack } from "svelte";
  import {
    completeQuestions,
    type DraftGap,
    draftOf,
    gapOf,
    isBlank,
    moveItem,
    newDraft,
    pastedOptions,
    QUIZ_MAX_QUESTIONS,
    QUIZ_OPTION_MAX,
    QUIZ_SECONDS,
    QUIZ_TEXT_MAX,
    type QuizDraft,
    type QuizQuestionInput,
  } from "../lib/quiz";
  import { t } from "../lib/state.svelte";
  import type { Key } from "../lib/translate";
  import QuizKey from "./QuizKey.svelte";

  interface Props {
    /** The saved questions. They can change under the editor: another window or an agent wrote them. */
    initial: readonly QuizQuestionInput[];
    save: (questions: QuizQuestionInput[]) => Promise<boolean>;
    /** How many questions are complete. */
    ready?: number;
  }

  let { initial, save, ready = $bindable(0) }: Props = $props();

  const SAVE_MS = 700;
  const GAPS: Record<DraftGap, Key> = {
    text: "quizzes.gapText",
    options: "quizzes.gapOptions",
    correct: "quizzes.gapCorrect",
  };
  const uid = $props.id();
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /** Slides a moved question to its place. Not svelte's `flip`: that one also stretches a card that opens or closes. */
  function slide(_node: Element, { from, to }: { from: DOMRect; to: DOMRect }) {
    const y = from.top - to.top;
    return { duration: still ? 0 : 200, css: (_t: number, u: number) => `transform: translateY(${y * u}px)` };
  }

  const first = untrack(() => initial.map(draftOf));
  let drafts = $state<QuizDraft[]>(first.length > 0 ? first : [newDraft()]);
  /** Key of the open question. */
  let open = $state<number | null>(untrack(() => (first.length > 0 ? null : (drafts[0]?.key ?? null))));
  let status = $state<"idle" | "saving" | "saved" | "failed">("idle");
  let list: HTMLOListElement | undefined = $state();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | null = null;
  let savedAs = JSON.stringify(completeQuestions(first));
  /** The list being saved right now. */
  let sending = "";

  const complete = $derived(completeQuestions(drafts));
  const unfinished = $derived(drafts.filter((d) => !isBlank(d) && gapOf(d) !== null).length);
  $effect(() => {
    ready = complete.length;
  });

  /** As the server stores text, so that its tidying of our own save does not look like someone else's edit. */
  const tidy = (json: string) => json.normalize("NFC").replace(/\s+/g, " ").replace(/ ?" ?/g, '"');

  // Questions saved by someone else replace these; the ones still being written here stay at the end.
  $effect(() => {
    const incoming = initial.map(draftOf);
    const next = JSON.stringify(completeQuestions(incoming));
    untrack(() => {
      if (tidy(next) === tidy(savedAs) || tidy(next) === tidy(sending)) return;
      clearTimeout(timer);
      savedAs = next;
      drafts = [...incoming, ...drafts.filter((d) => !isBlank(d) && gapOf(d) !== null)];
      if (drafts.length === 0) drafts = [newDraft()];
      open = null;
    });
  });

  // Every edit ends here: the complete questions, saved a moment after the last keystroke.
  $effect(() => {
    const next = JSON.stringify(complete);
    clearTimeout(timer);
    if (next === savedAs) return;
    timer = setTimeout(() => void flush(), SAVE_MS);
  });

  /** Saves now what is not saved yet. Resolves `false` when it could not. */
  export async function flush(): Promise<boolean> {
    clearTimeout(timer);
    if (running) await running;
    const list = completeQuestions(drafts);
    const next = JSON.stringify(list);
    if (next === savedAs) return true;
    status = "saving";
    sending = next;
    running = save(list);
    const ok = await running;
    running = null;
    if (ok) savedAs = next;
    status = ok ? "saved" : "failed";
    return ok;
  }

  onDestroy(() => {
    clearTimeout(timer);
    // Leaving the page in the middle of a sentence keeps what was complete.
    if (JSON.stringify(completeQuestions(drafts)) !== savedAs) void save(completeQuestions(drafts));
  });

  async function focusField(key: number, name: string) {
    await tick();
    list?.querySelector<HTMLElement>(`[data-key="${key}"] [data-field="${name}"]`)?.focus();
  }

  function add() {
    if (drafts.length >= QUIZ_MAX_QUESTIONS) return;
    const blank = drafts.find(isBlank);
    const draft = blank ?? newDraft(drafts.at(-1)?.seconds);
    if (!blank) drafts.push(draft);
    open = draft.key;
    void focusField(draft.key, "text");
  }

  function edit(draft: QuizDraft) {
    open = draft.key;
    void focusField(draft.key, "text");
  }

  function close(draft: QuizDraft) {
    open = null;
    void focusField(draft.key, "summary");
  }

  function remove(draft: QuizDraft) {
    const at = drafts.indexOf(draft);
    drafts.splice(at, 1);
    if (drafts.length === 0) drafts.push(newDraft());
    const near = drafts[Math.min(at, drafts.length - 1)];
    if (open === draft.key) open = drafts.length === 1 && near && isBlank(near) ? near.key : null;
    if (near) void focusField(near.key, open === near.key ? "text" : "summary");
  }

  function move(at: number, by: number) {
    const draft = drafts[at];
    drafts = moveItem(drafts, at, at + by);
    // Focus follows the question, on the same button (or the other one at the end of the list).
    if (draft) {
      const last = by < 0 ? at + by === 0 : at + by === drafts.length - 1;
      void focusField(draft.key, by < 0 === !last ? "up" : "down");
    }
  }

  function enter(event: KeyboardEvent, draft: QuizDraft, row: number) {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    if (row + 1 < draft.options.length) void focusField(draft.key, `option-${row + 1}`);
    else if (gapOf(draft) === "correct") void focusField(draft.key, "correct-0");
    else if (gapOf(draft) === null) add();
  }

  function paste(event: ClipboardEvent, draft: QuizDraft, row: number) {
    const lines = pastedOptions(event.clipboardData?.getData("text/plain") ?? "");
    if (!lines) return;
    event.preventDefault();
    lines.slice(0, draft.options.length - row).forEach((line, i) => (draft.options[row + i] = line));
  }

  const shapeName = (i: number) => t(`quizzes.${quizShape(i)}`);
</script>

<section class="qe" aria-labelledby="{uid}-title" data-testid="quiz-editor">
  <div class="qe__head">
    <h2 class="ppt-h2" id="{uid}-title">{t("quizzes.editorTitle")}</h2>
    <p class="qe__status" role="status" data-status={status}>
      {status === "saving" ? t("quizzes.saving") : status === "saved" ? t("quizzes.saved") : status === "failed" ? t("quizzes.notSaved") : ""}
    </p>
  </div>
  <p class="qe__hint">{t("quizzes.editorHint")}</p>

  <ol class="qe__list" bind:this={list}>
    {#each drafts as draft, i (draft.key)}
      {@const gap = isBlank(draft) ? null : gapOf(draft)}
      <li class="qe__item ppt-card" data-key={draft.key} data-open={open === draft.key} animate:slide>
        {#if open === draft.key}
          <div class="qe__bar">
            <span class="ppt-eyebrow">{t("quizzes.question", { n: i + 1 })}</span>
            <IconButton icon="trash" size="sm" label={t("quizzes.delete", { n: i + 1 })} onclick={() => remove(draft)} />
          </div>
          <label class="ppt-sr-only" for="{uid}-{draft.key}-text">{t("quizzes.questionText")}</label>
          <textarea class="ppt-input qe__text" id="{uid}-{draft.key}-text" data-field="text" rows="2" maxlength={QUIZ_TEXT_MAX}
            placeholder={t("quizzes.questionPlaceholder")} bind:value={draft.text} onkeydown={(e) => enter(e, draft, -1)}></textarea>

          <fieldset class="qe__options" aria-describedby="{uid}-{draft.key}-paste">
            <legend class="ppt-sr-only">{t("quizzes.correctLegend")}</legend>
            {#each draft.options as _, row}
              <div class="qe__option" data-i={row} data-correct={draft.correct === row}>
                <QuizKey index={row} />
                <label class="ppt-sr-only" for="{uid}-{draft.key}-{row}">{t("quizzes.option", { letter: quizLetter(row), shape: shapeName(row) })}</label>
                <input class="qe__input" id="{uid}-{draft.key}-{row}" data-field="option-{row}" maxlength={QUIZ_OPTION_MAX} autocomplete="off"
                  placeholder={t(row < 2 ? "quizzes.optionPlaceholder" : "quizzes.optionOptional", { letter: quizLetter(row) })}
                  bind:value={draft.options[row]} onkeydown={(e) => enter(e, draft, row)} onpaste={(e) => paste(e, draft, row)} />
                <label class="qe__correct" title={t("quizzes.markCorrect", { letter: quizLetter(row) })}>
                  <input type="radio" name="{uid}-{draft.key}-correct" data-field="correct-{row}" value={row} bind:group={draft.correct}
                    aria-label={t("quizzes.markCorrect", { letter: quizLetter(row) })} />
                  <span aria-hidden="true"><Icon name="check" size={18} /></span>
                </label>
              </div>
            {/each}
          </fieldset>

          <div class="qe__foot">
            <div class="qe__time">
              <span id="{uid}-{draft.key}-time">{t("quizzes.seconds")}</span>
              <div class="seg qe__seg" role="group" aria-labelledby="{uid}-{draft.key}-time">
                {#each QUIZ_SECONDS as seconds}
                  <button type="button" class="seg__btn" aria-pressed={draft.seconds === seconds} onclick={() => (draft.seconds = seconds)}
                    >{t("quizzes.secondsShort", { n: seconds })}</button>
                {/each}
              </div>
            </div>
            {#if gap}<p class="qe__gap"><Icon name="info" size={16} />{t(GAPS[gap])}</p>
            {:else if !isBlank(draft)}<Button size="sm" icon="check" onclick={() => close(draft)}>{t("quizzes.done")}</Button>{/if}
          </div>
          <p class="qe__paste" id="{uid}-{draft.key}-paste">{t("quizzes.pasteHint")}</p>
        {:else}
          <div class="qe__row">
            <button type="button" class="qe__summary" data-field="summary" onclick={() => edit(draft)}
              aria-label="{t('quizzes.edit', { n: i + 1 })}: {draft.text || t('quizzes.untitledQuestion')}">
              <span class="qe__n">{i + 1}</span>
              <span class="qe__line">
                <span class="qe__title">{softBreaks(draft.text) || t("quizzes.untitledQuestion")}</span>
                <span class="qe__meta">
                  {#if gap}<span class="qe__gap"><Icon name="info" size={14} />{t(GAPS[gap])}</span>
                  {:else}{t("quizzes.optionsCount", { n: draft.options.filter((o) => o.trim()).length })} · {t("quizzes.secondsShort", { n: draft.seconds })}{/if}
                </span>
              </span>
            </button>
            {#if drafts.length > 1}
              <IconButton icon="caret-up" size="sm" data-field="up" label={t("quizzes.moveUp", { n: i + 1 })} disabled={i === 0} onclick={() => move(i, -1)} />
              <IconButton icon="caret-down" size="sm" data-field="down" label={t("quizzes.moveDown", { n: i + 1 })} disabled={i === drafts.length - 1} onclick={() => move(i, 1)} />
            {/if}
            <IconButton icon="trash" size="sm" label={t("quizzes.delete", { n: i + 1 })} onclick={() => remove(draft)} />
          </div>
        {/if}
      </li>
    {/each}
  </ol>

  <div class="qe__add">
    <Button icon="plus" disabled={drafts.length >= QUIZ_MAX_QUESTIONS} onclick={add}>{t("quizzes.addQuestion")}</Button>
    {#if drafts.length >= QUIZ_MAX_QUESTIONS}<p class="qe__hint">{t("quizzes.maxQuestions")}</p>
    {:else if unfinished > 0}<p class="qe__hint">{unfinished === 1 ? t("quizzes.unfinishedOne") : t("quizzes.unfinished", { n: unfinished })}</p>{/if}
  </div>
</section>
