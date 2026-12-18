<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  /questions: audience questions pages (ADR-027). The open ones (for a presentation, or on their own) with their
  count and what waits for review, each linking to its page; then "Open a questions page" with an optional title, for
  talks given with another tool. Empty: what the feature does, in plain words. Titles are drawn through softBreaks,
  so a very long word breaks with a hyphen instead of widening the list.
-->
<script lang="ts">
  import { softBreaks } from "@pptaken/realtime/qa-text";
  import { Button, EmptyState, Icon, Loader, Notice } from "@pptaken/ui";
  import { onMount } from "svelte";
  import PageLayout from "../components/PageLayout.svelte";
  import PageSection from "../components/PageSection.svelte";
  import { describeWhen } from "../lib/format";
  import { listQuestions, openQuestions, type QaSessionView } from "../lib/questions";
  import { navigate, prefs, t } from "../lib/state.svelte";

  const uid = $props.id();
  let sessions = $state<QaSessionView[]>([]);
  let loading = $state(true);
  let loadError = $state(false);
  let title = $state("");
  let creating = $state(false);
  let createError = $state(false);

  async function load() {
    loading = true;
    loadError = false;
    try {
      sessions = await listQuestions();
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
      const qa = await openQuestions({ ...(title.trim() ? { title: title.trim() } : {}) });
      navigate(`/questions/${encodeURIComponent(qa.id)}`);
    } catch {
      createError = true;
    } finally {
      creating = false;
    }
  }

  function heading(qa: QaSessionView): string {
    return qa.title || qa.deckTitle || t("questions.pageTitle");
  }

  function meta(qa: QaSessionView): string {
    const parts = [
      qa.deckTitle ? t("questions.forDeck", { title: qa.deckTitle }) : t("questions.onItsOwn"),
      qa.counts.questions === 1 ? t("questions.countOne") : t("questions.count", { n: qa.counts.questions }),
      t("questions.opened", { ago: describeWhen(qa.createdAt, prefs.locale).text }),
    ];
    if (qa.title && qa.deckTitle && qa.title === qa.deckTitle) parts.shift();
    return parts.join(" · ");
  }
</script>

<PageLayout title={t("questions.title")} subtitle={t("questions.subtitle")}>
  {#if loading && sessions.length === 0}
    <Loader />
  {:else if loadError}
    <Notice tone="danger" title={t("questions.loadError")}>
      <div><Button size="sm" onclick={load}>{t("app.retry")}</Button></div>
    </Notice>
  {:else if sessions.length === 0}
    <EmptyState title={t("questions.emptyTitle")} text={t("questions.emptyText")} headingLevel={2}>
      {#snippet art()}
        <span class="qa-empty-art" aria-hidden="true"><Icon name="chats" size={40} /></span>
      {/snippet}
    </EmptyState>
  {:else}
    <PageSection id="qa-open" title={t("questions.openTitle")}>
      <ul class="trash-list" data-testid="qa-sessions">
        {#each sessions as qa (qa.id)}
          <li class="trash-item ppt-card" data-id={qa.id}>
            <div class="trash-item__text">
              <p class="trash-item__title">
                <a class="qa-row-link" href="/questions/{encodeURIComponent(qa.id)}">{softBreaks(heading(qa))}</a>
              </p>
              <p class="trash-item__meta">{softBreaks(meta(qa))}</p>
            </div>
            <div class="qa-row-tags">
              {#if qa.counts.held > 0}
                <span class="ppt-badge badge-pending"><span class="ppt-badge__dot" aria-hidden="true"></span>{t("questions.heldCount", { n: qa.counts.held })}</span>
              {/if}
              {#if !qa.accepting}
                <span class="ppt-badge badge-off"><span class="ppt-badge__dot" aria-hidden="true"></span>{t("questions.paused")}</span>
              {/if}
              <span class="qa-code-chip" aria-label="{t('questions.codeLabel')}: {qa.code.toUpperCase().split('').join(' ')}">{qa.code.toUpperCase()}</span>
            </div>
          </li>
        {/each}
      </ul>
    </PageSection>
  {/if}

  <PageSection id="qa-create" title={t("questions.createTitle")} description={t("questions.createText")} card>
    <form class="form-stack qa-create" novalidate onsubmit={create}>
      <div class="ppt-field">
        <label class="ppt-field__label" for="{uid}-title">{t("questions.titleLabel")}</label>
        <input class="ppt-input" id="{uid}-title" name="qa-title" maxlength="80" autocomplete="off"
          placeholder={t("questions.titlePlaceholder")} bind:value={title} aria-describedby="{uid}-title-hint" />
        <p class="ppt-field__hint" id="{uid}-title-hint">{t("questions.titleHint")}</p>
      </div>
      {#if createError}
        <Notice tone="danger" title={t("questions.createError")} ondismiss={() => (createError = false)} />
      {/if}
      <div><Button variant="primary" type="submit" icon="chats" loading={creating}>{t("questions.deckStart")}</Button></div>
    </form>
  </PageSection>
</PageLayout>
