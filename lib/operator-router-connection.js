import { escapeRouterOsString } from './zero-touch-onboarding.js';

const managedProfile = 'african-network-vouchers-v2';
const firstUse = String.raw`:local row [/ip hotspot user find where name=$user]
:if ([:len $row] = 1) do={
  :local note [/ip hotspot user get $row comment]
  :if ([:pick $note 0 4] = "AN2,") do={
    :local values [:toarray $note]
    :local first [:tonum ($values->4)]
    :local nowStamp ([:tonsec [:timestamp]] / 1000000000)
    :if (($values->2) = "elapsed" && $nowStamp < 1704067200) do={
      :foreach rowId in=[/ip hotspot active find where user=$user] do={ /ip hotspot active remove $rowId }
      :foreach rowId in=[/ip hotspot cookie find where user=$user] do={ /ip hotspot cookie remove $rowId }
      :error "Set the router clock before using elapsed vouchers"
    }
    :if ($first = 0 && $nowStamp >= 1704067200) do={
      /ip hotspot user set $row comment=([:pick $note 0 ([:len $note] - 1)] . $nowStamp)
    }
  }
}`;

export function operatorConnectionScript(origin, key, voucherSync = true) {
  const url = new URL('/api/onboarding/operator-heartbeat', origin);
  if (url.protocol !== 'https:') throw new Error('Router connection requires an HTTPS site.');
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid router connection key.');
  const fetch = `/tool fetch url="${escapeRouterOsString(url.href)}" http-method=post http-header-field="X-Operator-Router-Key:${key}" check-certificate=yes output=none`;
  const voucherUrl = escapeRouterOsString(new URL('/api/onboarding/operator-vouchers', url).href);
  const sync = `/tool fetch url="${voucherUrl}" http-method=post http-header-field="Content-Type:application/json,X-Operator-Router-Key:${key}" check-certificate=yes`;
  const policy = voucherSync ? 'read,write,test,ftp' : 'read,test,ftp';
  return [
    '# African Network owner connection. Paste this entire block into a RouterOS v7 terminal.',
    '{',
    '  :foreach item in=[/system scheduler find where name="african-network-owner-heartbeat"] do={ /system scheduler remove $item }',
    '  :foreach item in=[/system script find where name="african-network-owner-heartbeat"] do={ /system script remove $item }',
    ...(voucherSync ? [
      `  :local managedProfile [/ip hotspot user profile find where name="${managedProfile}"]`,
      `  :if ([:len $managedProfile] = 0) do={ /ip hotspot user profile add name="${managedProfile}" on-login="${escapeRouterOsString(firstUse)}" } else={ /ip hotspot user profile set $managedProfile on-login="${escapeRouterOsString(firstUse)}" }`,
    ] : []),
    `  /system script add name="african-network-owner-heartbeat" policy=${policy} source={`,
    '    :if ([/system script job print count-only where script="african-network-owner-heartbeat"] > 1) do={ :return }',
    ...(voucherSync ? [
    '    :local nowStamp ([:tonsec [:timestamp]] / 1000000000)',
    '    :if ($nowStamp >= 1704067200) do={',
    '      :foreach rowId in=[/ip hotspot user find where disabled=no and comment~"^AN2,.*,elapsed,"] do={',
    '        :local meta [:toarray [/ip hotspot user get $rowId comment]]',
    '        :local firstSeen [:tonum ($meta->4)]',
    '        :local duration [:tonum ($meta->3)]',
    '        :if ($firstSeen > 0 && $duration >= 300 && $nowStamp >= ($firstSeen + $duration)) do={',
    '          :local code [/ip hotspot user get $rowId name]',
    '          /ip hotspot user set $rowId disabled=yes',
    '          :foreach session in=[/ip hotspot active find where user=$code] do={ /ip hotspot active remove $session }',
    '          :foreach cookie in=[/ip hotspot cookie find where user=$code] do={ /ip hotspot cookie remove $cookie }',
    '        }',
    '      }',
    '    }',
    ] : []),
    `    ${fetch}`,
    ...(voucherSync ? [
    `    :local response [${sync} http-data="{\\\"version\\\":2}" output=user as-value]`,
    '    :local work [:deserialize from=json options=json.no-string-conversion value=($response->"data")]',
    '    :local batch ($work->"batch")',
    '    :if ([:typeof $batch] = "array") do={',
    '      :local batchId ($batch->"id")',
    '      :local result "ready"',
    '      :local mode ($batch->"mode")',
    '      :local marker ("AN2," . $batchId . ",")',
    '      :if ([:len [/ip hotspot find where disabled=no]] = 0) do={',
    '        :set result "hotspot_required"',
    '      } else={',
    '        :do {',
    '          :foreach code in=($batch->"codes") do={',
    '            :local existing [/ip hotspot user find where name=$code]',
    '            :if ([:len $existing] = 0) do={',
    '              :local limit [:totime "0s"]',
    '              :if ($mode = "connected") do={ :set limit [:totime (($batch->"seconds") . "s")] }',
    `              /ip hotspot user add name=$code password=$code profile="${managedProfile}" limit-uptime=$limit limit-bytes-total=($batch->"bytes") comment=($marker . $mode . "," . ($batch->"seconds") . ",0")`,
    '            } else={',
    '              :local note [/ip hotspot user get [:pick $existing 0] comment]',
    '              :if ([:pick $note 0 [:len $marker]] != $marker && $note != ("AN batch " . $batchId)) do={ :error "Voucher already exists" }',
    '            }',
    '          }',
    '        } on-error={ :set result "voucher_failed" }',
    '      }',
    '      :local receipt [:serialize to=json value={"version"=2; "batch"=$batchId; "result"=$result}]',
    `      ${sync} http-data=$receipt output=none`,
    '    }',
    '    :local reports [:toarray ""]',
    '    :foreach target in=($work->"tickets") do={',
    '      :local code ($target->"code")',
    '      :local batchId ($target->"batch")',
    '      :local action ($target->"action")',
    '      :local state "missing"',
    '      :local firstSeen 0',
    '      :local seconds 0',
    '      :local bytes 0',
    '      :local row [/ip hotspot user find where name=$code]',
    '      :if ([:len $row] = 1) do={',
    '        :local note [/ip hotspot user get $row comment]',
    '        :local marker ("AN2," . $batchId . ",")',
    '        :if ([:pick $note 0 [:len $marker]] = $marker || $note = ("AN batch " . $batchId)) do={',
    '          :local meta [:toarray $note]',
    '          :if ([:len $meta] = 5) do={ :set firstSeen [:tonum ($meta->4)] }',
    '          :set seconds ([:tonsec [/ip hotspot user get $row uptime]] / 1000000000)',
    '          :set bytes ([/ip hotspot user get $row bytes-in] + [/ip hotspot user get $row bytes-out])',
    '          :set state "unused"',
    '          :if ($seconds > 0 || $firstSeen > 0 || $bytes > 0) do={ :set state "used" }',
    '          :if ([:len [/ip hotspot active find where user=$code]] > 0) do={ :set state "active" }',
    '          :local cap ($target->"cap")',
    '          :local limit [:tonsec [/ip hotspot user get $row limit-uptime]]',
    '          :if (($cap > 0 && $bytes >= $cap) || ($limit > 0 && $seconds >= ($target->"seconds")) || (($meta->2) = "elapsed" && $firstSeen > 0 && $nowStamp >= ($firstSeen + ($target->"seconds")))) do={ :set state "expired" }',
    '          :if ([/ip hotspot user get $row disabled] && $state != "expired") do={ :set state "revoked" }',
    '          :if ($state = "expired" || $action = "revoke" || $action = "delete") do={',
    '            /ip hotspot user set $row disabled=yes',
    '            :foreach session in=[/ip hotspot active find where user=$code] do={ /ip hotspot active remove $session }',
    '            :foreach cookie in=[/ip hotspot cookie find where user=$code] do={ /ip hotspot cookie remove $cookie }',
    '            :if ($action = "revoke") do={ :set state "revoked" }',
    '            :if ($action = "delete") do={ /ip hotspot user remove $row; :set state "deleted" }',
    '            :if ($state = "expired" && $action != "delete") do={ /ip hotspot user remove $row }',
    '          }',
    '        }',
    '      }',
    '      :set reports ($reports, {"code"=$code; "state"=$state; "first_seen"=$firstSeen; "seconds"=$seconds; "bytes"=$bytes})',
    '    }',
    '    :if ([:len $reports] > 0) do={',
    '      :local receipt [:serialize to=json value={"version"=2; "observations"=$reports}]',
    `      ${sync} http-data=$receipt output=none`,
    '    }',
    ] : []),
    '  }',
    `  /system scheduler add name="african-network-owner-heartbeat" interval=2m on-event="/system script run african-network-owner-heartbeat" policy=${policy}`,
    '  /system script run african-network-owner-heartbeat',
    '}',
  ].join('\n');
}
