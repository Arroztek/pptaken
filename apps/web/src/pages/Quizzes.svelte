<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  /quiz: the open quizzes (ADR-028) and "New quiz" with an optional title. A quiz is temporary, and the page says so
  before one is created.
-->
<script lang="ts">
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { Button, EmptyState, Icon, Loader, Notice } from "@pptaken/ui";
  import { onMount } from "svelte";
  import PageLayout from "../components/PageLayout.svelte";
  import PageSection from "../components/PageSection.svelte";
  import { describeWhen } from "../lib/format";
  import { createQuiz, listQuizzes, type QuizInfo } from "../lib/quiz";
  import { navigate, prefs, t } from "../lib/state.svelte";
  import "../quiz.css";

  const uid = $props.id();
  let quizzes = $state<QuizInfo[]>([]);
  let loading = $state(true);
  let loadError = $state(false);
  let title = $state("");
  let creating = $state(false);
  let createError = $state(false);

  async function load() {
    loading = true;
    loadError = false;
    try {
      quizzes = await listQuizzes();
    } catch {
      loadError = true;
    } finally {
      loading = false;
    }
  }

  onMount(() => void load());

  async function create(event: SubmitEvent) {
    event.preventDefault();
    creating = true;
    createError = false;
    try {
      const quiz = await createQuiz(title.trim());
      navigate(`/quiz/${encodeURIComponent(quiz.id)}`);
    } catch {
      createError = true;
    } finally {
      creating = false;
    }
  }

  const statusOf = (quiz: QuizInfo) =>
    quiz.phase === "lobby" ? t("quizzes.waiting") : quiz.phase === "podium" ? t("quizzes.finished") : t("quizzes.playing");

  function meta(quiz: QuizInfo): string {
    const n = quiz.questions.length;
    return [
      n === 1 ? t("quizzes.questionOne") : t("quizzes.questionCount", { n }),
      quiz.playerCount === 1 ? t("quizzes.playerOne") : t("quizzes.playerCount", { n: quiz.playerCount }),
      t("quizzes.opened", { ago: describeWhen(quiz.createdAt, prefs.locale).text }),
    ].join(" · ");
  }
</script>

<PageLayout title={t("quizzes.title")} subtitle={t("quizzes.subtitle")}>
  {#if loading && quizzes.length === 0}
    <Loader />
  {:else if loadError}
    <Notice tone="danger" title={t("quizzes.loadError")}>
      <div><Button size="sm" onclick={load}>{t("app.retry")}</Button></div>
    </Notice>
  {:else if quizzes.length === 0}
    <EmptyState title={t("quizzes.emptyTitle")} text={t("quizzes.emptyText")} headingLevel={2}>
      {#snippet art()}
        <span class="qa-empty-art" aria-hidden="true"><Icon name="podium" size={40} /></span>
      {/snippet}
    </EmptyState>
  {:else}
    <PageSection id="quiz-open" title={t("quizzes.openTitle")}>
      <ul class="trash-list" data-testid="quiz-list">
        {#each quizzes as quiz (quiz.id)}
          <li class="trash-item ppt-card" data-id={quiz.id}>
            <div class="trash-item__text">
              <p class="trash-item__title">
                <a class="qa-row-link" href="/quiz/{encodeURIComponent(quiz.id)}">{softBreaks(quiz.title || t("quizzes.pageTitle"))}</a>
              </p>
              <p class="trash-item__meta">{meta(quiz)}</p>
            </div>
            <div class="qa-row-tags">
              <span class="ppt-badge" class:badge-ok={quiz.phase !== "lobby" && quiz.phase !== "podium"} class:badge-off={quiz.phase === "lobby" || quiz.phase === "podium"}
                ><span class="ppt-badge__dot" aria-hidden="true"></span>{statusOf(quiz)}</span>
              <span class="qa-code-chip" aria-label="{t('quizzes.codeLabel')}: {quiz.code.toUpperCase().split('').join(' ')}">{quiz.code.toUpperCase()}</span>
            </div>
          </li>
        {/each}
      </ul>
    </PageSection>
  {/if}

  <PageSection id="quiz-create" title={t("quizzes.createTitle")} description={t("quizzes.createText")} card>
    <form class="form-stack" novalidate onsubmit={create}>
      <div class="ppt-field">
        <label class="ppt-field__label" for="{uid}-title">{t("quizzes.titleLabel")}</label>
        <input class="ppt-input" id="{uid}-title" name="quiz-title" maxlength="80" autocomplete="off"
          placeholder={t("quizzes.titlePlaceholder")} bind:value={title} aria-describedby="{uid}-title-hint" />
        <p class="ppt-field__hint" id="{uid}-title-hint">{t("quizzes.titleHint")}</p>
      </div>
      {#if createError}
        <Notice tone="danger" title={t("quizzes.createError")} ondismiss={() => (createError = false)} />
      {/if}
      <div><Button variant="primary" type="submit" icon="plus" loading={creating}>{t("quizzes.createAction")}</Button></div>
    </form>
  </PageSection>
</PageLayout>
