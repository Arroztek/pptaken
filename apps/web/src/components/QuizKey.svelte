<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!--
  The badge of an answer option (ADR-028): its shape and colour with its letter inside, the same on the phone, the
  room screen and here. Decorative: the caller says the letter in words where it matters. Sized by --qk-size.
-->
<script lang="ts">
  import { QUIZ_SHAPE_PATHS, quizLetter, quizShape } from "@pptaken/realtime/quiz-text";

  let { index }: { index: number } = $props();
  const shape = $derived(quizShape(index));
</script>

<span class="qk" data-i={index} data-shape={shape} aria-hidden="true">
  <svg viewBox="0 0 48 48" focusable="false">
    <path d={QUIZ_SHAPE_PATHS[shape]} fill="currentColor" stroke="currentColor" stroke-width="4" stroke-linejoin="round" />
  </svg>
  <b>{quizLetter(index)}</b>
</span>
