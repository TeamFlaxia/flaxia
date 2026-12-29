<!--
  Theia Frost Cloud — affectUI "Frost Cloud" illustration (MIT), copied faithfully.
  https://www.affectui.com/illustrations/frost-cloud
  The illustration lives as a self-contained SVG asset (public/theia/frost-cloud.svg)
  so its content palette stays outside the UI colour-token scan.
-->
<script lang="ts">
interface Props {
  /** Square frame size in px; the illustration fills the box */
  size?: number;
  /** Decorative inside labelled controls; set false to expose an image with label */
  decorative?: boolean;
  /** Accessible description of the illustration */
  label?: string;
}

let {
  size = 50,
  decorative = true,
  label = 'A frosted white cloud with eyes that floats, looks around and blinks',
}: Props = $props();
</script>

<img
  class="theia-frost-cloud"
  src="/theia/frost-cloud.svg"
  width={size}
  height={size}
  alt={decorative ? '' : label}
  aria-hidden={decorative ? 'true' : undefined}
  draggable="false"
/>

<style>
  .theia-frost-cloud {
    display: block;
    flex: none;
    object-fit: contain;
    user-select: none;
  }
</style>
