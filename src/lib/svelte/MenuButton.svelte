<script lang="ts">
import { t } from '../i18n.ts';

let { onclick, expanded = false }: { onclick: () => void; expanded?: boolean } = $props();
</script>

<button
  type="button"
  class="post-menu-button"
  aria-label={t('post_actions.more_actions')}
  aria-haspopup="menu"
  aria-expanded={expanded}
  onclick={(event) => {
    event.stopPropagation();
    onclick();
  }}>⋯</button
>
