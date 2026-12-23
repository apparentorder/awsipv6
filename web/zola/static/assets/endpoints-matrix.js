const EPDB_STATUS_CLASS = ['endpoint-nx', 'endpoint-ipv4', 'endpoint-ipv6-dualstack', 'endpoint-ipv6'];
const EPDB_STATUS_LABEL = ['-', 'IPv4', 'opt-in', 'IPv6'];

async function initSqliteBlood() {
    if (this.sqlBlood) return;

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
        return;
    }

    const dbBytes = new Uint8Array(await dbResp.arrayBuffer());
    const ex = wasmResult.instance.exports;
    const td = new TextDecoder('utf-8');
    const te = new TextEncoder();

    const dbPtr = ex.blood_alloc(dbBytes.length, 4) >>> 0;
    new Uint8Array(ex.memory.buffer, dbPtr, dbBytes.length).set(dbBytes);

    if (ex.sqlreader_validate(dbPtr, dbBytes.length) !== 1) {
        document.getElementById('matrix-table-caption').textContent = 'Invalid SQLite file.';
        return;
    }

    // Pre-allocate reusable scratch buffers in WASM linear memory
    const selCap = 4096;
    const selPtr = ex.blood_alloc(selCap, 1) >>> 0;
    const outCap = 1024 * 1024;
    const outPtr = ex.blood_alloc(outCap, 1) >>> 0;

    // Read ordered service names once
    const svcWritten = ex.sqlreader_read_services(dbPtr, dbBytes.length, outPtr, outCap) >>> 0;
    let mem = new Uint8Array(ex.memory.buffer);
    const serviceNames = [];
    let p = outPtr;
    const svcEnd = outPtr + svcWritten;
    while (p < svcEnd) {
        const len = mem[p++];
        serviceNames.push(td.decode(mem.subarray(p, p + len)));
        p += len;
    }

    this.sqlBlood = {
        ex,
        td,
        te,
        dbPtr,
        dbLen: dbBytes.length,
        selPtr,
        selCap,
        outPtr,
        outCap,
        serviceNames,
    };

    initRegions();
}

function copyToClipboard(text, element) {
    navigator.clipboard.writeText(text).then(() => {
        if (element) {
            const originalTitle = element.title;
            element.title = 'Copied!';
            element.style.color = '#22c55e';
            setTimeout(() => {
                element.title = originalTitle;
                element.style.color = '';
            }, 1500);
        }
    });
}

function handleCellClick(row, td) {
    const hostnames = [];
    if (row.endpoint_default_hostname) {
        hostnames.push(row.endpoint_default_hostname);
    }
    if (row.endpoint_dualstack_hostname && row.endpoint_dualstack_hostname !== row.endpoint_default_hostname) {
        hostnames.push(row.endpoint_dualstack_hostname);
    }

    if (hostnames.length > 0) {
        copyToClipboard(hostnames.join(', '), td);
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
    const { ex, td, dbPtr, dbLen, outPtr, outCap } = this.sqlBlood;
    const written = ex.sqlreader_read_regions(dbPtr, dbLen, outPtr, outCap) >>> 0;
    const mem = new Uint8Array(ex.memory.buffer);

    this.allRegions = {};
    let p = outPtr;
    const end = outPtr + written;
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
        this.allRegions[regionName] = { regionName, partitionName, description, shortDescription };
    }

    try {
        setSelectedRegions(JSON.parse(window.localStorage.getItem('regionSelection')));
    } catch (_) {
        setSelectedRegions(undefined);
    }
}

function loadEndpointsTable() {
    document.getElementById('matrix-table-caption').textContent = 'Loading EPDB ...';

    const { ex, td, te, dbPtr, dbLen, selPtr, outPtr, outCap, serviceNames } = this.sqlBlood;
    const regionNamesOrdered = this.selectedRegions.toSorted();
    const selCount = regionNamesOrdered.length;

    let mem = new Uint8Array(ex.memory.buffer);
    let selOff = 0;
    for (let i = 0; i < selCount; i++) {
        const rb = te.encode(regionNamesOrdered[i]);
        mem[selPtr + selOff++] = rb.length;
        mem.set(rb, selPtr + selOff);
        selOff += rb.length;
    }

    // Single WASM call scans the unmodified SQLite B-tree and returns all selected cells
    const written = ex.sqlreader_query_matrix(dbPtr, dbLen, selPtr, selOff, outPtr, outCap) >>> 0;
    mem = new Uint8Array(ex.memory.buffer);

    const headTr = document.createElement('tr');
    headTr.appendChild(document.createElement('th')).textContent = 'Service';

    for (const regionName of regionNamesOrdered) {
        const region = this.allRegions[regionName];

        const th = headTr.appendChild(document.createElement('th'));
        const regionDiv = th.appendChild(document.createElement('div'));
        const descrDiv = th.appendChild(document.createElement('div'));
        regionDiv.textContent = region.regionName;
        descrDiv.textContent = region.shortDescription;
        descrDiv.classList.add('text-xs', 'text-gray-500', 'font-light');
    }

    const fragment = document.createDocumentFragment();
    let p = outPtr;

    for (let si = 0; si < serviceNames.length; si++) {
        const serviceName = serviceNames[si];
        const tr = fragment.appendChild(document.createElement('tr'));
        tr.appendChild(document.createElement('th')).textContent = serviceName;

        for (let ri = 0; ri < selCount; ri++) {
            const regionName = regionNamesOrdered[ri];
            const fsByte = mem[p++];
            const status = fsByte >> 4;
            const flags = fsByte & 0x0f;

            const defLen = mem[p++];
            const defHost = defLen === 0 ? null : td.decode(mem.subarray(p, p + defLen));
            p += defLen;

            const dsLen = mem[p++];
            const dsHost = dsLen === 0 ? null : td.decode(mem.subarray(p, p + dsLen));
            p += dsLen;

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

            const tdEl = tr.insertCell(-1);
            tdEl.style.cursor = 'pointer';
            tdEl.title = 'Click to copy hostname(s)';
            tdEl.onclick = () => handleCellClick(row, tdEl);

            const endpointClassDiv = tdEl.appendChild(document.createElement('div'));
            const endpointClassSpan = endpointClassDiv.appendChild(document.createElement('span'));

            tdEl.classList.add(EPDB_STATUS_CLASS[status]);
            endpointClassSpan.textContent = EPDB_STATUS_LABEL[status];

            tdEl.classList.add('tooltip-container');
            tdEl.appendChild(createTooltipDivForRow(row));
        }
    }

    document.getElementById('matrix-table-head').replaceChildren(headTr);
    document.getElementById('matrix-table-body').replaceChildren(fragment);
    document.getElementById('matrix-table-caption').textContent = 'AWS Service APIs Public Endpoints';
}

function createTooltipDivForRow(row) {
    const tooltipDiv = document.createElement('div');
    tooltipDiv.classList.add('tooltip');

    const table = tooltipDiv.appendChild(document.createElement('table'));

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
    codeDefaultHostname.textContent = row.endpoint_default_hostname;
    codeDefaultHostname.title = 'Click to copy';
    codeDefaultHostname.style.cursor = 'pointer';
    codeDefaultHostname.onclick = () => copyToClipboard(row.endpoint_default_hostname, codeDefaultHostname);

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
    codeDualstackHostname.textContent = row.endpoint_dualstack_hostname;
    codeDualstackHostname.title = 'Click to copy';
    codeDualstackHostname.style.cursor = 'pointer';
    codeDualstackHostname.onclick = () => copyToClipboard(row.endpoint_dualstack_hostname, codeDualstackHostname);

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

    return tooltipDiv;
}

function populateRegionDropdown() {
    const dropdown = document.getElementById('region-dropdown');
    dropdown.innerHTML = '';

    for (const regionName in this.allRegions) {
        const region = this.allRegions[regionName];
        const label = document.createElement('label');
        label.className = 'block px-2 py-0 hover:bg-gray-100 cursor-pointer flex items-center text-sm whitespace-nowrap';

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
    buttonContainer.className = 'flex justify-between px-2 py-2 border-t sticky bottom-0 bg-white';

    const selectAllBtn = document.createElement('button');
    selectAllBtn.textContent = 'Select all matching';
    selectAllBtn.className = 'text-xs bg-blue-500 text-white px-2 py-1 rounded hover:bg-blue-600';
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
    resetBtn.className = 'text-xs bg-gray-500 text-white px-2 py-1 rounded hover:bg-gray-600';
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

    for (const row of tbody.rows) {
        const matches = row.cells[0].textContent.toLowerCase().includes(val);
        row.style.display = matches ? '' : 'none';
    }
}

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
    if (event.key !== 'Escape' || event.target.id !== 'region-search') {
        return;
    }

    event.target.value = '';
    document.getElementById('region-dropdown').classList.add('hidden');
    document.querySelectorAll('#region-dropdown label').forEach(label => {
        label.style.display = '';
    });
});

initSqliteBlood().then(() => {
    loadEndpointsTable();
    populateRegionDropdown();
});
