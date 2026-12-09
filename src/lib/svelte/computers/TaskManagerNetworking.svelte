<script lang="ts">
// The XP Task Manager's Networking tab: the guest's real adapters from
// /proc/net/dev and /sys/class/net, their counters turned into rates, and the
// selected adapter's scrolling history. Loopback is not an adapter.
import Icon from '../../computers/shell/Icon.svelte';
import { fmtRate } from '../../computers/shell/format.ts';
import {
  graphMax,
  type LinkInfo,
  type NetRate,
} from '../../computers/shell/task-manager-samples.ts';
import TaskManagerGraph from './TaskManagerGraph.svelte';

interface Props {
  interfaces: NetRate[];
  links: LinkInfo[];
  history: Record<string, { rx: number[]; tx: number[] }>;
  guestRunning: boolean;
}

let { interfaces, links, history, guestRunning }: Props = $props();

let selected = $state<string | null>(null);

const adapters = $derived(interfaces.filter((entry) => entry.iface !== 'lo'));
const active = $derived(adapters.find((entry) => entry.iface === selected) ?? adapters[0] ?? null);
const link = $derived(links.find((entry) => entry.iface === active?.iface) ?? null);

const series = $derived(history[active?.iface ?? ''] ?? { rx: [], tx: [] });
const combined = $derived(series.rx.map((value, index) => value + (series.tx[index] ?? 0)));
const speedBytesPerSec = $derived(link?.speedMbps ? link.speedMbps * 125_000 : 0);
const axisMax = $derived(speedBytesPerSec || graphMax(combined, 1024));
const currentRate = $derived(active ? active.rxPerSec + active.txPerSec : 0);
const utilization = $derived(speedBytesPerSec ? Math.min(100, (currentRate / speedBytesPerSec) * 100) : null);

const speedText = (mbps: number | null): string =>
  mbps === null ? 'unknown' : mbps >= 1000 ? `${+(mbps / 1000).toFixed(1)} Gbps` : `${mbps} Mbps`;

function move(delta: number): void {
  if (!adapters.length) return;
  const at = Math.max(
    0,
    adapters.findIndex((entry) => entry.iface === active?.iface),
  );
  const next = Math.min(adapters.length - 1, Math.max(0, at + delta));
  selected = adapters[next]!.iface;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    move(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    move(-1);
  }
}
</script>

{#if guestRunning && adapters.length}
  <div class="tm-tab-body">
    <div class="tm-table-scroll tm-net-table-scroll">
      <table class="tm-table tm-net-table" role="grid" tabindex="0" aria-label="Network adapters" onkeydown={onKeydown}>
        <colgroup>
          <col class="tm-col-adapter" />
          <col class="tm-col-state" />
          <col class="tm-col-speed" />
          <col class="tm-col-rate" />
          <col class="tm-col-rate" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Adapter</th>
            <th scope="col">State</th>
            <th scope="col">Link Speed</th>
            <th scope="col">Received</th>
            <th scope="col">Sent</th>
          </tr>
        </thead>
        <tbody>
          {#each adapters as adapter (adapter.iface)}
            {@const adapterLink = links.find((entry) => entry.iface === adapter.iface) ?? null}
            <tr
              data-iface={adapter.iface}
              class:selected={active?.iface === adapter.iface}
              tabindex={active?.iface === adapter.iface ? 0 : -1}
              onclick={() => (selected = adapter.iface)}
              onkeydown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  selected = adapter.iface;
                }
              }}
            >
              <td class="ellipsis" title={adapter.iface}>{adapter.iface}</td>
              <td>{adapterLink?.state ?? 'unknown'}</td>
              <td>{speedText(adapterLink?.speedMbps ?? null)}</td>
              <td class="num">{fmtRate(adapter.rxPerSec)}</td>
              <td class="num">{fmtRate(adapter.txPerSec)}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    <section class="tm-net-graph" aria-label={`${active?.iface ?? 'Adapter'} history`}>
      <h3 class="tm-perf-heading">
        <Icon name="net" size={14} /> {active?.iface ?? 'Adapter'}
        <span class="tm-net-caption">
          {fmtRate(currentRate)}
          {#if utilization !== null}
            · {utilization.toFixed(1)}% of {speedText(link?.speedMbps ?? null)}
          {:else}
            · link speed not reported
          {/if}
        </span>
      </h3>
      <TaskManagerGraph values={combined} max={axisMax} color="net" label="Network utilization history" height={90} />
      <p class="tm-graph-scale muted">Axis: {fmtRate(axisMax)}</p>
    </section>
  </div>
{:else}
  <div class="tm-notice">
    <span class="tm-notice-icon"><Icon name="net" size={22} /></span>
    <div>
      <p class="tm-notice-title">No network adapters</p>
      <p class="muted">The guest reports no network interface besides loopback.</p>
    </div>
  </div>
{/if}
