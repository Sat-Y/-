/**
 * ui/panel-right.js — 右侧属性+调试面板
 *
 * 职责：
 *   1. 显示选中物件/瓦片的属性（可编辑）
 *   2. 调试日志（带时间戳，自动滚动）
 */

export function createPanelRight(container, core, mapStore, assetLibrary) {
  let _el = null;
  let _propsEl = null;
  let _logEl = null;
  let _selectedObj = null;

  function build() {
    _el = document.createElement('div');
    Object.assign(_el.style, {
      width: '240px',
      flexShrink: '0',
      display: 'flex',
      flexDirection: 'column',
      borderLeft: '1px solid rgba(170,220,190,0.25)',
      background: 'rgba(255,255,255,0.4)',
      overflow: 'hidden',
      fontFamily: "'Microsoft YaHei', sans-serif",
      fontSize: '11px',
    });

    _el.innerHTML = `
      <div id="rp-props" style="border-bottom:1px solid rgba(170,220,190,0.2);overflow-y:auto;max-height:45%;">
        <div style="padding:6px 10px;font-weight:600;color:#5a7a6a;border-bottom:1px solid rgba(170,220,190,0.15);">📋 属性</div>
        <div id="rp-props-content" style="padding:8px;"></div>
      </div>
      <div style="flex:1;display:flex;flex-direction:column;overflow:hidden;">
        <div style="padding:6px 10px;font-weight:600;color:#5a7a6a;border-bottom:1px solid rgba(170,220,190,0.15);display:flex;align-items:center;justify-content:space-between;">
          <span>🔍 调试日志</span>
          <button id="rp-clear-log" style="font-size:10px;padding:2px 6px;cursor:pointer;border:1px solid rgba(200,100,100,0.3);border-radius:3px;background:rgba(200,100,100,0.1);color:#8a4a4a;">清除</button>
        </div>
        <div id="rp-log" style="flex:1;overflow-y:auto;padding:6px 8px;font-family:monospace;font-size:10px;line-height:1.6;color:#4a5a4a;"></div>
      </div>
    `;

    container.appendChild(_el);
    _propsEl = _el.querySelector('#rp-props-content');
    _logEl = _el.querySelector('#rp-log');

    // 清除日志按钮
    _el.querySelector('#rp-clear-log').addEventListener('click', () => {
      core.logger.clear();
    });

    // 监听日志更新
    core.logger.setUpdateHandler(_renderLog);

    // 监听选中瓦片（地面层点击时）
    core.bus.on('tile:selected', (data) => {
      _selectedObj = null;
      _renderTileProps(data);
    });

    // 监听选中物件
    core.bus.on('object:selected', (obj) => {
      _selectedObj = obj;
      _renderObjectProps(obj);
    });

    // 初始渲染
    _renderEmptyProps();
    _renderLog(core.logger.lines);
  }

  function _renderEmptyProps() {
    _propsEl.innerHTML = `
      <div style="color:#8a9a8a;text-align:center;padding:12px;">
        点击地图上的瓦片或物件<br>查看/编辑属性
      </div>
    `;
  }

  function _renderTileProps(data) {
    const { gridX, gridY, assetId } = data;
    const meta = assetId ? assetLibrary.getAsset(assetId) : null;

    _propsEl.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="color:#6a9a7a;font-weight:600;">地面瓦片</span>
          <span style="color:#8a9a8a;font-size:10px;">(${gridX}, ${gridY})</span>
        </div>
        ${meta ? `
          <div style="display:flex;align-items:center;gap:8px;">
            <canvas id="rp-tile-thumb" width="32" height="32" style="image-rendering:pixelated;border:1px solid rgba(170,220,190,0.3);border-radius:3px;"></canvas>
            <div>
              <div style="font-weight:500;">${meta.name}</div>
              <div style="color:#8a9a8a;font-size:10px;">${meta.id}</div>
            </div>
          </div>
          <div>
            <label style="color:#8a9a8a;font-size:10px;">名称:</label>
            <input id="rp-tile-name" type="text" value="${meta.name}" style="width:100%;box-sizing:border-box;padding:3px 6px;border:1px solid rgba(170,220,190,0.3);border-radius:3px;font-size:11px;margin-top:2px;">
          </div>
          <div>
            <label style="color:#8a9a8a;font-size:10px;">描述:</label>
            <textarea id="rp-tile-desc" rows="2" style="width:100%;box-sizing:border-box;padding:3px 6px;border:1px solid rgba(170,220,190,0.3);border-radius:3px;font-size:11px;resize:vertical;margin-top:2px;">${meta.description || ''}</textarea>
          </div>
          <div>
            <label style="color:#8a9a8a;font-size:10px;">标签:</label>
            <div style="display:flex;gap:3px;flex-wrap:wrap;margin-top:2px;">
              ${meta.tags.map(t => `<span style="padding:1px 6px;background:rgba(100,160,130,0.15);border-radius:8px;font-size:10px;color:#5a7a6a;">${t}</span>`).join('')}
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <label style="color:#8a9a8a;font-size:10px;">可通行:</label>
            <input id="rp-tile-walkable" type="checkbox" ${meta.walkable ? 'checked' : ''}>
          </div>
        ` : `
          <div style="color:#8a9a8a;">空白格子</div>
        `}
      </div>
    `;

    // 绘制缩略图
    if (meta) {
      const thumbCanvas = _propsEl.querySelector('#rp-tile-thumb');
      const thumb = assetLibrary.getThumbnail(assetId);
      if (thumbCanvas && thumb) {
        const ctx = thumbCanvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(thumb, 0, 0, 32, 32);
      }

      // 绑定编辑事件
      const nameInput = _propsEl.querySelector('#rp-tile-name');
      const descInput = _propsEl.querySelector('#rp-tile-desc');
      const walkInput = _propsEl.querySelector('#rp-tile-walkable');

      if (nameInput) {
        nameInput.addEventListener('change', () => {
          meta.name = nameInput.value;
          core.logger.action(`修改瓦片名称: ${meta.id} → "${nameInput.value}"`);
        });
      }
      if (descInput) {
        descInput.addEventListener('change', () => {
          meta.description = descInput.value;
        });
      }
      if (walkInput) {
        walkInput.addEventListener('change', () => {
          meta.walkable = walkInput.checked;
          core.logger.action(`修改可通行: ${meta.id} → ${walkInput.checked}`);
          core.bus.emit('map:changed', { source: 'property' });
        });
      }
    }
  }

  function _renderObjectProps(obj) {
    if (!obj) { _renderEmptyProps(); return; }

    const currentScale = obj.scale || 100;

    _propsEl.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="color:#6a9a7a;font-weight:600;">物件</span>
          <span style="color:#8a9a8a;font-size:10px;">${obj.id}</span>
        </div>
        <div>
          <label style="color:#8a9a8a;font-size:10px;">素材:</label>
          <span style="font-size:11px;">${obj.asset}</span>
        </div>
        <div style="display:flex;gap:8px;">
          <div><label style="color:#8a9a8a;font-size:10px;">坐标:</label> (${obj.x}, ${obj.y})</div>
          <div><label style="color:#8a9a8a;font-size:10px;">大小:</label> ${obj.gridW || 1}×${obj.gridH || 1}</div>
        </div>
        <div>
          <label style="color:#8a9a8a;font-size:10px;">缩放:</label>
          <div style="display:flex;align-items:center;gap:6px;margin-top:2px;">
            <input id="rp-obj-scale" type="range" min="10" max="300" value="${currentScale}" style="flex:1;height:12px;cursor:pointer;accent-color:#6a9a7a;">
            <span id="rp-obj-scale-val" style="font-size:11px;color:#5a7a6a;min-width:35px;">${currentScale}%</span>
          </div>
        </div>
        <div>
          <label style="color:#8a9a8a;font-size:10px;">名称:</label>
          <input id="rp-obj-name" type="text" value="${obj.name || ''}" style="width:100%;box-sizing:border-box;padding:3px 6px;border:1px solid rgba(170,220,190,0.3);border-radius:3px;font-size:11px;margin-top:2px;">
        </div>
        <div>
          <label style="color:#8a9a8a;font-size:10px;">描述:</label>
          <textarea id="rp-obj-desc" rows="2" style="width:100%;box-sizing:border-box;padding:3px 6px;border:1px solid rgba(170,220,190,0.3);border-radius:3px;font-size:11px;resize:vertical;margin-top:2px;">${obj.description || ''}</textarea>
        </div>
        <div>
          <label style="color:#8a9a8a;font-size:10px;">标签:</label>
          <input id="rp-obj-tags" type="text" value="${(obj.tags || []).join(', ')}" placeholder="逗号分隔" style="width:100%;box-sizing:border-box;padding:3px 6px;border:1px solid rgba(170,220,190,0.3);border-radius:3px;font-size:11px;margin-top:2px;">
        </div>
        <div style="display:flex;gap:12px;align-items:center;">
          <label style="color:#8a9a8a;font-size:10px;display:flex;align-items:center;gap:3px;">
            <input id="rp-obj-walkable" type="checkbox" ${obj.properties?.walkable ? 'checked' : ''}> 可通行
          </label>
        </div>
        <div style="display:flex;gap:4px;margin-top:4px;">
          <button id="rp-obj-delete" style="flex:1;padding:4px;font-size:10px;cursor:pointer;border:1px solid rgba(220,80,80,0.3);border-radius:3px;background:rgba(220,80,80,0.1);color:#a44;">删除</button>
        </div>
      </div>
    `;

    // 绑定事件
    const nameInput = _propsEl.querySelector('#rp-obj-name');
    const descInput = _propsEl.querySelector('#rp-obj-desc');
    const tagsInput = _propsEl.querySelector('#rp-obj-tags');
    const walkInput = _propsEl.querySelector('#rp-obj-walkable');
    const delBtn = _propsEl.querySelector('#rp-obj-delete');
    const scaleInput = _propsEl.querySelector('#rp-obj-scale');
    const scaleValEl = _propsEl.querySelector('#rp-obj-scale-val');

    scaleInput?.addEventListener('input', () => {
      const val = parseInt(scaleInput.value);
      scaleValEl.textContent = `${val}%`;
      mapStore.updateObject(obj.id, { scale: val });
      core.bus.emit('map:changed', { source: 'property' });
    });

    nameInput?.addEventListener('change', () => {
      mapStore.updateObject(obj.id, { name: nameInput.value });
      core.logger.action(`修改物件名称: ${obj.id} → "${nameInput.value}"`);
    });
    descInput?.addEventListener('change', () => {
      mapStore.updateObject(obj.id, { description: descInput.value });
    });
    tagsInput?.addEventListener('change', () => {
      const tags = tagsInput.value.split(',').map(t => t.trim()).filter(Boolean);
      mapStore.updateObject(obj.id, { tags });
    });
    walkInput?.addEventListener('change', () => {
      const props = { ...(obj.properties || {}), walkable: walkInput.checked };
      mapStore.updateObject(obj.id, { properties: props });
      core.bus.emit('map:changed', { source: 'property' });
    });
    delBtn?.addEventListener('click', () => {
      core.bus.emit('object:delete', { id: obj.id });
    });
  }

  function _renderLog(lines) {
    if (!_logEl) return;
    const colors = {
      info: '#4a5a4a',
      warn: '#8a6a20',
      error: '#aa3030',
      action: '#4a7ab5',
      ai: '#7a5ab5',
    };
    _logEl.innerHTML = lines.map(l => {
      const clr = colors[l.category] || colors.info;
      return `<div style="color:${clr};"><span style="color:#8a9a8a;">${l.ts}</span> ${l.msg}</div>`;
    }).join('');
    _logEl.scrollTop = _logEl.scrollHeight;
  }

  return {
    build,
    showTileProps: (data) => _renderTileProps(data),
    showObjectProps: (obj) => _renderObjectProps(obj),
    clearProps: () => _renderEmptyProps(),
    get element() { return _el; },
  };
}
