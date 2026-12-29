<script lang="ts">
  // The coloured dot a Claude account is told by, wherever one is meant. The
  // name next to it (or the tooltip around it) says the same in words.
  let { color }: { color: string } = $props();
</script>

<span class="dot" style="background: {color}" aria-hidden="true"></span>

<style>
  .dot {
    display: inline-block;
    flex-shrink: 0;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    /* An edge, for the themes that come close to one of the colours. */
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--text) 35%, transparent);
  }
</style>
