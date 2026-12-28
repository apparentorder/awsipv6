(() => {
const EPDB_STATUS_CLASS = ['endpoint-nx', 'endpoint-ipv4', 'endpoint-ipv6-dualstack', 'endpoint-ipv6'];
const EPDB_STATUS_LABEL = ['-', 'IPv4', 'opt-in', 'IPv6'];

const BLOOD_OUT_INITIAL = 1024 * 1024;
const BLOOD_OUT_MAX = 16 * 1024 * 1024;

// Calls a sqlreader export that writes into an output buffer. The reader returns 0 on any
// error (buffer too small, malformed record, limit exceeded); grow the buffer and retry up to
// BLOOD_OUT_MAX, then fail loudly. decode(mem, ptr, written) must return { result, end }.
function bloodCallGrow(ex, initialCap, call, decode) {
    let cap = Math.max(1024, initialCap);
    for (;;) {
        const ptr = ex.blood_alloc(cap, 1) >>> 0;
        if (ptr === 0) throw new Error(`blood_sqlite: allocation of ${cap} bytes failed`);
        try {
            const written = call(ptr, cap) >>> 0;
            if (written !== 0) {
                if (written > cap) throw new Error(`blood_sqlite: wrote ${written} bytes into ${cap}-byte buffer`);
                const { result, end } = decode(new Uint8Array(ex.memory.buffer), ptr, written);
                if (end !== ptr + written) {
                    throw new Error(`blood_sqlite: decoded ${end - ptr} bytes, reader wrote ${written}`);
                }
                return result;
            }
        } finally {
            ex.blood_free(ptr, cap, 1);
        }
        if (cap >= BLOOD_OUT_MAX) throw new Error(`blood_sqlite: query failed even with ${cap}-byte buffer`);
        cap = Math.min(cap * 2, BLOOD_OUT_MAX);
    }
}

function showMatrixError(err) {
    console.error(err);
    document.getElementById('matrix-table-caption').textContent = `Error loading endpoint data: ${err.message}`;
}

// Returns true on success, false on failure (the error message stays in #matrix-table-caption).
async function initSqliteBlood() {
    if (this.sqlBlood) return true;

    document.getElementById('matrix-table-caption').textContent = 'Fetching EPDB ...';

    const [dbResp, wasmResult] = await Promise.all([
        fetch('assets/endpoints.sqlite--but.cloudfront.does.not.want.to.compress.binary.data.so.lets.just.call.it.xml'),
        WebAssembly.instantiateStreaming
            ? WebAssembly.instantiateStreaming(fetch('assets/blood_sqlite.wasm'), {}).catch(async () => {
                  const r = await fetch('assets/blood_sqlite.wasm');
                  return WebAssembly.instantiate(await r.arrayBuffer(), {});
              })
            : fetch('assets/blood_sqlite.wasm').then(r => r.arrayBuffer()).then(b => WebAssembly.instantiate(b, {})),
    ]);

    if (!dbResp.ok) {
        document.getElementById('matrix-table-caption').textContent = 'Could not load SQLite file.';
        return false;
    }

    const dbBytes = new Uint8Array(await dbResp.arrayBuffer());
    const ex = wasmResult.instance.exports;
    const td = new TextDecoder('utf-8');
    const te = new TextEncoder();

    const dbPtr = ex.blood_alloc(dbBytes.length, 4) >>> 0;
    new Uint8Array(ex.memory.buffer, dbPtr, dbBytes.length).set(dbBytes);

    if (ex.sqlreader_validate(dbPtr, dbBytes.length) !== 1) {
        document.getElementById('matrix-table-caption').textContent = 'Invalid SQLite file.';
        return false;
    }

    // Read ordered service names once
    let serviceNames;
    try {
        serviceNames = bloodCallGrow(
            ex, 64 * 1024,
            (ptr, cap) => ex.sqlreader_read_services(dbPtr, dbBytes.length, ptr, cap),
            (mem, ptr, written) => {
                const names = [];
                let p = ptr;
                const end = ptr + written;
                while (p < end) {
                    const len = mem[p++];
                    names.push(td.decode(mem.subarray(p, p + len)));
                    p += len;
                }
                return { result: names, end: p };
            },
        );
    } catch (err) {
        showMatrixError(err);
        return false;
    }

    this.sqlBlood = {
        ex,
        td,
        te,
        dbPtr,
        dbLen: dbBytes.length,
        serviceNames,
    };

    try {
        initRegions();
    } catch (err) {
        showMatrixError(err);
        this.sqlBlood = undefined;
        return false;
    }
    return true;
}

const matrixCellData = new WeakMap();
const TOOLTIP_SHOW_DELAY_MS = 200;
const TOOLTIP_HIDE_DELAY_MS = 100;

let sharedTooltipEl = null;
let tooltipShowTimer = null;
let tooltipHideTimer = null;
let activeTooltipCell = null;
let tooltipPinned = false;
let matrixTooltipDelegationReady = false;

function copyToClipboard(text, element) {
    navigator.clipboard.writeText(text).then(() => {
        if (!element) return;
        const original = element.textContent;
        element.textContent = 'Copied';
        setTimeout(() => {
            element.textContent = original;
        }, 1500);
    });
}

function addCopyButton(cell, hostname) {
    if (!hostname) return;
    const button = cell.appendChild(document.createElement('button'));
    button.type = 'button';
    button.className = 'btn matrix-copy-btn';
    button.textContent = 'Copy';
    button.addEventListener('click', (event) => {
        event.stopPropagation();
        copyToClipboard(hostname, button);
    });
}

function getSharedTooltip() {
    if (sharedTooltipEl && sharedTooltipEl.isConnected) return sharedTooltipEl;

    const tip = document.createElement('div');
    tip.id = 'matrix-shared-tooltip';
    tip.className = 'tooltip matrix-shared-tooltip';
    tip.setAttribute('role', 'tooltip');

    tip.addEventListener('pointerenter', () => {
        clearTooltipTimers();
    });
    tip.addEventListener('pointerleave', (event) => {
        if (tooltipPinned) return;
        if (activeTooltipCell && event.relatedTarget instanceof Node && activeTooltipCell.contains(event.relatedTarget)) {
            return;
        }
        scheduleHideSharedTooltip();
    });

    document.body.appendChild(tip);
    sharedTooltipEl = tip;
    return tip;
}

function clearTooltipTimers() {
    clearTimeout(tooltipShowTimer);
    clearTimeout(tooltipHideTimer);
    tooltipShowTimer = null;
    tooltipHideTimer = null;
}

function hideSharedTooltip() {
    clearTooltipTimers();
    activeTooltipCell = null;
    tooltipPinned = false;
    const tip = document.getElementById('matrix-shared-tooltip');
    if (!tip) return;
    tip.classList.remove('tooltip-visible');
    tip.replaceChildren();
}

function scheduleHideSharedTooltip() {
    clearTimeout(tooltipHideTimer);
    tooltipHideTimer = setTimeout(hideSharedTooltip, TOOLTIP_HIDE_DELAY_MS);
}

function positionSharedTooltip(anchorEl) {
    const tip = getSharedTooltip();
    const margin = 8;
    const gap = 8;

    if (window.innerWidth <= 640) {
        tip.style.top = 'auto';
        tip.style.bottom = `${margin}px`;
        tip.style.left = `${margin}px`;
        tip.style.right = `${margin}px`;
        return;
    }

    tip.style.bottom = '';
    tip.style.right = '';
    const rect = anchorEl.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();

    let top = rect.bottom + gap;
    let left = rect.left;

    if (left + tipRect.width > window.innerWidth - margin) {
        left = window.innerWidth - tipRect.width - margin;
    }
    if (left < margin) left = margin;

    if (top + tipRect.height > window.innerHeight - margin) {
        top = rect.top - tipRect.height - gap;
    }
    if (top < margin) top = margin;

    tip.style.top = `${Math.round(top)}px`;
    tip.style.left = `${Math.round(left)}px`;
}

function fillSharedTooltip(row) {
    const tip = getSharedTooltip();
    tip.replaceChildren();

    const table = tip.appendChild(document.createElement('table'));

    const caption = table.appendChild(document.createElement('caption'));
    caption.textContent = `${row.service_name} @ ${row.region_name}`;
    caption.classList.add('matrix-tooltip-head');

    const tbody = table.appendChild(document.createElement('tbody'));
    tbody.classList.add('matrix-tooltip-endpoints');

    const trDefault = tbody.appendChild(document.createElement('tr'));

    const tdDefault = trDefault.appendChild(document.createElement('td'));
    tdDefault.textContent = 'default';

    const tdDefaultHostname = trDefault.appendChild(document.createElement('td'));
    const codeDefaultHostname = tdDefaultHostname.appendChild(document.createElement('code'));
    codeDefaultHostname.textContent = row.endpoint_default_hostname || '-';
    addCopyButton(tdDefaultHostname, row.endpoint_default_hostname);

    const tdDefaultExtra = trDefault.appendChild(document.createElement('td'));

    if (row.endpoint_default_has_ipv6 && row.endpoint_default_has_ipv4) {
        tdDefaultExtra.textContent = 'IPv4, IPv6';
        codeDefaultHostname.classList.add('endpoint-ipv6');
    } else if (row.endpoint_default_has_ipv6) {
        tdDefaultExtra.textContent = 'IPv6 ONLY';
        codeDefaultHostname.classList.add('endpoint-ipv6');
    } else if (row.endpoint_default_has_ipv4) {
        tdDefaultExtra.textContent = 'IPv4';
        codeDefaultHostname.classList.add('endpoint-ipv4');
    } else {
        tdDefaultExtra.textContent = '-';
        codeDefaultHostname.classList.add('endpoint-nx');
    }

    const trDualstack = tbody.appendChild(document.createElement('tr'));

    const tdDualstack = trDualstack.appendChild(document.createElement('td'));
    tdDualstack.textContent = 'dualstack (opt-in)';

    const tdDualstackHostname = trDualstack.appendChild(document.createElement('td'));
    const codeDualstackHostname = tdDualstackHostname.appendChild(document.createElement('code'));
    codeDualstackHostname.textContent = row.endpoint_dualstack_hostname || '-';
    addCopyButton(tdDualstackHostname, row.endpoint_dualstack_hostname);

    const tdDualstackExtra = trDualstack.appendChild(document.createElement('td'));

    if (row.endpoint_dualstack_has_ipv6 && row.endpoint_dualstack_has_ipv4) {
        tdDualstackExtra.textContent = 'IPv4, IPv6';
        codeDualstackHostname.classList.add('endpoint-ipv6-dualstack');
    } else if (row.endpoint_dualstack_has_ipv6) {
        tdDualstackExtra.textContent = 'IPv6 ONLY';
        codeDualstackHostname.classList.add('endpoint-ipv6-dualstack');
    } else if (row.endpoint_dualstack_has_ipv4) {
        tdDualstackExtra.textContent = 'IPv4 ONLY';
        codeDualstackHostname.classList.add('endpoint-ipv4');
    } else {
        tdDualstackExtra.textContent = '-';
        codeDualstackHostname.classList.add('endpoint-nx');
    }
}

function showSharedTooltip(td, pinned) {
    const row = matrixCellData.get(td);
    if (!row) return;

    clearTooltipTimers();
    fillSharedTooltip(row);
    const tip = getSharedTooltip();
    // Size is measurable while hidden; position before revealing to avoid a 0,0 flash.
    tip.classList.remove('tooltip-visible');
    tip.style.top = '0px';
    tip.style.left = '0px';
    positionSharedTooltip(td);
    tip.classList.add('tooltip-visible');
    activeTooltipCell = td;
    tooltipPinned = !!pinned;
}

function scheduleShowSharedTooltip(td) {
    clearTimeout(tooltipShowTimer);
    tooltipShowTimer = setTimeout(() => {
        if (tooltipPinned && activeTooltipCell === td) return;
        showSharedTooltip(td);
    }, TOOLTIP_SHOW_DELAY_MS);
}

function initMatrixTooltipDelegation() {
    if (matrixTooltipDelegationReady) return;
    matrixTooltipDelegationReady = true;

    const tbody = document.getElementById('matrix-table-body');

    tbody.addEventListener('pointerover', (event) => {
        const td = event.target.closest('td');
        if (!td || !tbody.contains(td) || !matrixCellData.has(td)) return;

        const fromTd = event.relatedTarget instanceof Element ? event.relatedTarget.closest('td') : null;
        if (fromTd === td) return;

        clearTimeout(tooltipHideTimer);
        tooltipHideTimer = null;
        scheduleShowSharedTooltip(td);
    });

    tbody.addEventListener('pointerout', (event) => {
        const td = event.target.closest('td');
        if (!td || !tbody.contains(td) || !matrixCellData.has(td)) return;

        const toTd = event.relatedTarget instanceof Element ? event.relatedTarget.closest('td') : null;
        if (toTd === td) return;

        // Clear any pending show before the tooltip-contains early return; otherwise a
        // neighbor cell armed while crossing the gap can still fire after we enter the tip.
        if (tooltipShowTimer !== null) {
            clearTimeout(tooltipShowTimer);
            tooltipShowTimer = null;
        }

        if (tooltipPinned) return;

        if (sharedTooltipEl && event.relatedTarget instanceof Node && sharedTooltipEl.contains(event.relatedTarget)) {
            return;
        }

        scheduleHideSharedTooltip();
    });

    tbody.addEventListener('click', (event) => {
        const td = event.target.closest('td');
        if (!td || !tbody.contains(td) || !matrixCellData.has(td)) return;
        showSharedTooltip(td, true);
    });

    if (!window.__awsipv6MatrixTooltipWindowBound) {
        window.__awsipv6MatrixTooltipWindowBound = true;
        window.addEventListener('scroll', () => {
            if (!tooltipPinned) {
                document.getElementById('matrix-shared-tooltip')?.classList.remove('tooltip-visible');
            }
        }, true);
        window.addEventListener('resize', () => {
            document.getElementById('matrix-shared-tooltip')?.classList.remove('tooltip-visible');
        });
        document.addEventListener('click', (event) => {
            if (!tooltipPinned) return;
            const tip = document.getElementById('matrix-shared-tooltip');
            if (tip && tip.contains(event.target)) return;
            if (activeTooltipCell && activeTooltipCell.contains(event.target)) return;
            hideSharedTooltip();
        });
    }
}

function setSelectedRegions(regionList) {
    try {
        if (!Array.isArray(regionList)) {
            regionList = JSON.parse(regionList);
        }
    } catch (_) {
        regionList = undefined;
    }

    if (!regionList || !Array.isArray(regionList) || regionList.length === 0) {
        regionList = [
            'ap-southeast-2',
            'ca-central-1',
            'cn-north-1',
            'eu-central-1',
            'eusc-de-east-1',
            'il-central-1',
            'us-east-1',
            'us-gov-west-1',
            'us-west-1',
        ];
    }

    this.selectedRegions = [...new Set(regionList.filter((r) => r in this.allRegions))];
    window.localStorage.setItem('regionSelection', JSON.stringify(this.selectedRegions));
}

function initRegions() {
    const { ex, td, dbPtr, dbLen } = this.sqlBlood;
    this.allRegions = bloodCallGrow(
        ex, 64 * 1024,
        (ptr, cap) => ex.sqlreader_read_regions(dbPtr, dbLen, ptr, cap),
        (mem, ptr, written) => decodeRegions(mem, ptr, ptr + written, td),
    );

    try {
        setSelectedRegions(JSON.parse(window.localStorage.getItem('regionSelection')));
    } catch (_) {
        setSelectedRegions(undefined);
    }
}

function decodeRegions(mem, p, end, td) {
    const allRegions = {};
    while (p < end) {
        const nl = mem[p++];
        const regionName = td.decode(mem.subarray(p, p + nl));
        p += nl;
        const pl = mem[p++];
        const partitionName = td.decode(mem.subarray(p, p + pl));
        p += pl;
        const dl = mem[p++];
        const description = td.decode(mem.subarray(p, p + dl));
        p += dl;

        const geoMatch = description.match(/\((.*)\)\s*$/);
        const shortDescription = geoMatch ? geoMatch[1] : description;
        allRegions[regionName] = { regionName, partitionName, description, shortDescription };
    }
    return { result: allRegions, end: p };
}

function loadEndpointsTable() {
    document.getElementById('matrix-table-caption').textContent = 'Loading EPDB ...';
    hideSharedTooltip();

    const { ex, td, te, dbPtr, dbLen, serviceNames } = this.sqlBlood;
    const regionNamesOrdered = this.selectedRegions.toSorted();
    const selCount = regionNamesOrdered.length;

    let cells;
    try {
        cells = queryMatrix(ex, td, te, dbPtr, dbLen, serviceNames.length, regionNamesOrdered);
    } catch (err) {
        showMatrixError(err);
        return;
    }

    const headTr = document.createElement('tr');
    headTr.appendChild(document.createElement('th')).textContent = 'Service';

    for (const regionName of regionNamesOrdered) {
        const region = this.allRegions[regionName];

        const th = headTr.appendChild(document.createElement('th'));
        const regionDiv = th.appendChild(document.createElement('div'));
        const descrDiv = th.appendChild(document.createElement('div'));
        regionDiv.textContent = region.regionName;
        descrDiv.textContent = region.shortDescription;
        descrDiv.classList.add('matrix-region-desc');
    }

    const fragment = document.createDocumentFragment();
    let ci = 0;

    for (let si = 0; si < serviceNames.length; si++) {
        const serviceName = serviceNames[si];
        const tr = fragment.appendChild(document.createElement('tr'));
        tr.appendChild(document.createElement('th')).textContent = serviceName;

        for (let ri = 0; ri < selCount; ri++) {
            const regionName = regionNamesOrdered[ri];
            const [status, flags, defHost, dsHost] = cells[ci++];

            const row = {
                service_name: serviceName,
                region_name: regionName,
                endpoint_default_hostname: defHost,
                endpoint_default_has_ipv6: (flags & 1) ? 1 : 0,
                endpoint_default_has_ipv4: (flags & 2) ? 1 : 0,
                endpoint_dualstack_hostname: dsHost,
                endpoint_dualstack_has_ipv6: (flags & 4) ? 1 : 0,
                endpoint_dualstack_has_ipv4: (flags & 8) ? 1 : 0,
            };

            // Minimal cell markup: status label only. Tooltip content lives in one shared element.
            const tdEl = tr.insertCell(-1);
            tdEl.style.cursor = 'pointer';
            tdEl.classList.add(EPDB_STATUS_CLASS[status]);
            tdEl.textContent = EPDB_STATUS_LABEL[status];
            matrixCellData.set(tdEl, row);
        }
    }

    document.getElementById('matrix-table-head').replaceChildren(headTr);
    document.getElementById('matrix-table-body').replaceChildren(fragment);
    document.getElementById('matrix-table-caption').textContent = 'AWS Service APIs Public Endpoints';
}

// Encode the sorted selection, run one matrix query (grow-and-retry on the output buffer),
// and decode exactly serviceCount * selected.length cells. Throws on any reader error.
function queryMatrix(ex, td, te, dbPtr, dbLen, serviceCount, regionNamesOrdered) {
    const selCount = regionNamesOrdered.length;
    if (selCount === 0) return [];
    const encoded = regionNamesOrdered.map((r) => te.encode(r));
    const selLen = encoded.reduce((n, rb) => n + 1 + rb.length, 0);
    const selPtr = ex.blood_alloc(selLen, 1) >>> 0;
    if (selPtr === 0) throw new Error('blood_sqlite: selection allocation failed');
    try {
        const mem = new Uint8Array(ex.memory.buffer);
        let off = selPtr;
        for (const rb of encoded) {
            if (rb.length > 255) throw new Error('blood_sqlite: region name too long');
            mem[off++] = rb.length;
            mem.set(rb, off);
            off += rb.length;
        }
        const expectedCells = serviceCount * selCount;
        return bloodCallGrow(
            ex, Math.max(BLOOD_OUT_INITIAL, expectedCells * 96),
            (ptr, cap) => ex.sqlreader_query_matrix(dbPtr, dbLen, selPtr, selLen, ptr, cap),
            (m, ptr, written) => {
                const end = ptr + written;
                const out = new Array(expectedCells);
                let p = ptr;
                for (let i = 0; i < expectedCells; i++) {
                    if (p + 3 > end) throw new Error('blood_sqlite: truncated matrix output');
                    const fsByte = m[p++];
                    const defLen = m[p++];
                    const defHost = defLen === 0 ? null : td.decode(m.subarray(p, p + defLen));
                    p += defLen;
                    const dsLen = m[p++];
                    const dsHost = dsLen === 0 ? null : td.decode(m.subarray(p, p + dsLen));
                    p += dsLen;
                    out[i] = [fsByte >> 4, fsByte & 0x0f, defHost, dsHost];
                }
                return { result: out, end: p };
            },
        );
    } finally {
        ex.blood_free(selPtr, selLen, 1);
    }
}

function populateRegionDropdown() {
    const dropdown = document.getElementById('region-dropdown');
    dropdown.innerHTML = '';

    for (const regionName in this.allRegions) {
        const region = this.allRegions[regionName];
        const label = document.createElement('label');
        label.className = 'region-option block px-2 py-0 cursor-pointer flex items-center text-sm whitespace-nowrap';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = regionName;
        checkbox.checked = this.selectedRegions.includes(regionName);
        checkbox.onchange = handleRegionChange;

        const span = document.createElement('span');
        span.textContent = `${region.regionName} (${region.shortDescription})`;
        span.className = 'px-1';

        label.appendChild(checkbox);
        label.appendChild(span);
        dropdown.appendChild(label);
    }

    const buttonContainer = document.createElement('div');
    buttonContainer.className = 'region-dropdown-actions';

    const selectAllBtn = document.createElement('button');
    selectAllBtn.textContent = 'Select all matching';
    selectAllBtn.className = 'btn btn-accent';
    selectAllBtn.onclick = () => {
        const visibleLabels = document.querySelectorAll('#region-dropdown label:not([style*="display: none"])');
        visibleLabels.forEach(label => {
            const checkbox = label.querySelector('input[type="checkbox"]');
            if (checkbox) checkbox.checked = true;
        });
        handleRegionChange();
    };

    const resetBtn = document.createElement('button');
    resetBtn.textContent = 'Reset';
    resetBtn.className = 'btn btn-muted';
    resetBtn.onclick = () => {
        setSelectedRegions(null);
        loadEndpointsTable();
        populateRegionDropdown();
    };

    buttonContainer.appendChild(selectAllBtn);
    buttonContainer.appendChild(resetBtn);
    dropdown.appendChild(buttonContainer);
}

function filterRegions() {
    const input = document.getElementById('region-search');
    const filter = input.value.toLowerCase();
    const labels = document.querySelectorAll('#region-dropdown label');

    document.getElementById('region-dropdown').classList.remove('hidden');

    labels.forEach(label => {
        const text = label.textContent.toLowerCase();
        label.style.display = text.includes(filter) ? '' : 'none';
    });
}

function handleRegionChange() {
    const checkboxes = document.querySelectorAll('#region-dropdown input[type="checkbox"]');
    const selected = Array.from(checkboxes).filter(cb => cb.checked).map(cb => cb.value);
    setSelectedRegions(selected);
    loadEndpointsTable();
    const input = document.getElementById('region-search');
    input.focus();
    input.select();
}

function filterServices(input) {
    const val = input.value.toLowerCase();
    const tbody = document.getElementById('matrix-table-body');
    hideSharedTooltip();

    for (const row of tbody.rows) {
        const matches = row.cells[0].textContent.toLowerCase().includes(val);
        row.style.display = matches ? '' : 'none';
    }
}

if (!window.__awsipv6MatrixUiBound) {
    window.__awsipv6MatrixUiBound = true;

    document.addEventListener('click', function(event) {
        const dropdown = document.getElementById('region-dropdown');
        const input = document.getElementById('region-search');

        if (!input) return;

        if (!input.contains(event.target) && !dropdown.contains(event.target)) {
            dropdown.classList.add('hidden');
            input.value = '';
            document.querySelectorAll('#region-dropdown label').forEach(label => {
                label.style.display = '';
            });
        }
    });

    document.addEventListener('keydown', function(event) {
        if (event.key !== 'Escape') return;

        hideSharedTooltip();

        if (event.target.id !== 'region-search') return;

        event.target.value = '';
        document.getElementById('region-dropdown').classList.add('hidden');
        document.querySelectorAll('#region-dropdown label').forEach(label => {
            label.style.display = '';
        });
    });
}

window.filterServices = filterServices;
window.filterRegions = filterRegions;

initSqliteBlood().then((ok) => {
    if (!ok) return;
    initMatrixTooltipDelegation();
    loadEndpointsTable();
    populateRegionDropdown();
}).catch((err) => {
    showMatrixError(err);
});
})();
