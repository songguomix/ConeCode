import type { Locale } from '../../stores/language.store';

function messages(locale: Locale) {
  const pick = (en: string, zh: string, zhHant: string, ja: string) => ({ en, zh, zhHant, ja })[locale];
  // Protocol and store errors arrive as bilingual strings. Match the Chinese part
  // because different errors may share the same English summary.
  const errors = new Map<string, string>();
  function addError(en: string, zh: string, zhHant: string, ja: string) {
    errors.set(zh, pick(en, zh, zhHant, ja));
  }
  addError('Invalid block', '区块配置无效', '區塊設定無效', 'ブロックの設定が無効です');
  addError('Requires block protocol v1', '需要区块协议 v1', '需要區塊通訊協定 v1', 'ブロックプロトコル v1 が必要です');
  addError('Unsupported permission', '权限不受支持', '不支援此權限', 'この権限には対応していません');
  addError(
    'Theme status requires theme.read', '主题状态需要 theme.read',
    '主題狀態需要 theme.read', 'テーマの状態を表示するには theme.read が必要です',
  );
  addError(
    'Duplicate ID or block limit reached', '重复标识或区块已满',
    '識別碼重複或區塊數量已達上限', 'ID が重複しているか、ブロック数の上限に達しました',
  );
  addError(
    'Corrupt settings. Recovered the last valid layout.', '配置损坏，已使用上次有效布局',
    '設定已損毀，已使用上次有效的版面配置', '設定が破損していたため、前回の有効なレイアウトを復元しました',
  );
  addError(
    'Could not read the layout. Defaults loaded.', '布局读取失败，已载入默认界面',
    '無法讀取版面配置，已載入預設介面', 'レイアウトを読み込めなかったため、既定の画面を表示しています',
  );
  addError(
    'Another window updated the layout. Reload to continue.', '其他窗口已更新，请重新读取',
    '其他視窗已更新，請重新載入', '別のウィンドウで更新されました。再読み込みしてください',
  );
  addError('Storage unavailable', '无法读取本地存储', '無法讀取本機儲存空間', 'ローカルストレージを読み込めません');
  addError(
    'Save failed. Check available storage or reload.', '未保存，请检查存储空间或重新读取',
    '未儲存，請檢查儲存空間或重新載入', '保存できませんでした。空き容量を確認するか、再読み込みしてください',
  );
  addError('Cannot switch layouts. Storage unavailable.', '无法切换', '無法切換', 'レイアウトを切り替えられません');
  addError(
    'Layout changed. Cancel and reopen the editor.', '布局已更改，请取消后重新打开',
    '版面配置已變更，請取消後重新開啟', 'レイアウトが変更されました。キャンセルして開き直してください',
  );

  errors.set('invalidJson', pick('Invalid JSON', 'JSON 无效', 'JSON 無效', 'JSON が無効です'));
  errors.set('tooLarge', pick('File exceeds 16 KB', '文件超过 16 KB', '檔案超過 16 KB', 'ファイルが 16 KB を超えています'));
  errors.set('reserved', pick('The ai.* prefix is reserved', 'ai.* 是保留前缀', 'ai.* 是保留前綴', 'ai.* は予約済みの接頭辞です'));

  return {
    error: (message: string) => errors.get(message.split(' / ', 1)[0]) ?? message,
    sidebar: pick('Sidebar', '侧栏', '側欄', 'サイドバー'),
    editor: pick('Editor', '编辑器', '編輯器', 'エディター'),
    chat: pick('Chat / RSI', '对话 / RSI', '對話 / RSI', 'チャット / RSI'),
    workspace: pick('Workspace', '工作区', '工作區', 'ワークスペース'),
    top: pick('Sidebar top', '侧栏顶部', '側欄頂部', 'サイドバー上部'),
    bottom: pick('Sidebar bottom', '侧栏底部', '側欄底部', 'サイドバー下部'),
    dark: pick('Dark', '深色', '深色', 'ダーク'),
    light: pick('Light', '浅色', '淺色', 'ライト'),
    missingExtension: pick(
      'Missing. Reinstall in Blocks.',
      '扩展缺失，请在区块管理中重装',
      '找不到擴充功能，請在區塊管理中重新安裝',
      '拡張機能が見つかりません。「ブロック」で再インストールしてください。',
    ),
    retry: pick('Retry', '重试', '重試', '再試行'),
    disable: pick('Disable', '停用', '停用', '無効にする'),
    extension: pick('Extension', '扩展', '擴充功能', '拡張機能'),

    reorder: pick('Drag to reorder', '拖动排序', '拖曳以排序', 'ドラッグして並べ替え'),
    system: pick('System · fixed position', '系统 · 位置固定', '系統 · 位置固定', 'システム · 位置固定'),
    reinstall: pick('Missing, reinstall', '缺失，请重新安装', '找不到擴充功能，請重新安裝', '見つかりません。再インストールしてください'),
    shortcut: pick('Built-in shortcut', '内置入口', '內建捷徑', '組み込みショートカット'),
    hiddenSuffix: pick(' · Hidden', ' · 隐藏', ' · 隱藏', ' · 非表示'),
    pinnedSuffix: pick(' · Pinned', ' · 已固定', ' · 已固定', ' · 固定済み'),
    size: pick(' size', '尺寸', '尺寸', 'のサイズ'),
    zone: pick(' zone', '区域', '區域', 'の配置先'),
    up: pick(' up', '上移', '上移', 'を上に移動'),
    down: pick(' down', '下移', '下移', 'を下に移動'),
    hide: pick(' hide', '隐藏', '隱藏', 'を非表示にする'),
    show: pick(' show', '显示', '顯示', 'を表示する'),
    unpin: pick(' unpin', '解除固定', '解除固定', 'の固定を解除'),
    pin: pick(' pin', '固定', '固定', 'を固定'),
    reset: pick(' reset', '重置', '重設', 'をリセット'),
    details: pick('Details & configuration', '详情与配置', '詳細資料與設定', '詳細と設定'),
    managed: pick('Managed by the main window', '由主窗口管理，不可移除', '由主視窗管理，無法移除', 'メインウィンドウで管理されているため削除できません'),
    shortcutOnly: pick(
      'Shortcut only. Existing permissions apply.',
      '仅调整入口，不影响原功能及授权',
      '僅調整捷徑，不影響原有功能及權限',
      '変更されるのはショートカットのみです。機能と権限は変わりません。',
    ),
    permissions: pick('Permissions', '权限', '權限', '権限'),
    noneAdded: pick('None added', '无新增', '無新增權限', '追加なし'),
    uninstall: pick('Uninstall, retain position', '卸载并保留位置', '解除安裝並保留位置', '位置を保持してアンインストール'),
    forget: pick('Forget block', '移除引用', '移除參照', '参照を削除'),
    search: pick('Search names, regions or IDs', '搜索名称、区域或 ID', '搜尋名稱、區域或 ID', '名前、配置先、ID で検索'),
    importBlock: pick('Import block', '导入区块', '匯入區塊', 'ブロックをインポート'),
    grant: pick('Grant', '授权', '授權', '権限を付与'),
    noExtra: pick('No extra permissions', '无额外权限', '無額外權限', '追加の権限なし'),
    install: pick('Grant & install', '授权并安装', '授權並安裝', '許可してインストール'),
    cancel: pick('Cancel', '取消', '取消', 'キャンセル'),
    noMatches: pick('No matching blocks', '没有匹配的区块', '找不到相符的區塊', '一致するブロックがありません'),
    empty: pick('Empty · move blocks here', '空区域 · 可移入区块', '空白區域 · 可移入區塊', '空き領域 · ここにブロックを移動できます'),
    editLayout: pick('Edit layout', '编辑布局', '編輯版面配置', 'レイアウトを編集'),
    editHint: pick(
      'Drag handles or use the arrows and region menus. Finish to apply.',
      '拖动手柄或使用箭头与区域菜单。完成后一起生效。',
      '拖曳控點，或使用箭頭與區域選單。按下「完成」後一併套用。',
      'ハンドルをドラッグするか、矢印と配置先メニューを使います。「完了」で変更をまとめて適用します。',
    ),
    defaultLayout: pick('Default layout', '恢复默认布局', '還原預設版面配置', '既定のレイアウトに戻す'),
    undo: pick('Undo', '撤销', '復原', '元に戻す'),
    finish: pick('Finish', '完成', '完成', '完了'),
    hiddenDetail: pick(' Hidden', ' 隐藏', ' 隱藏', ' 非表示'),
    proposal: pick('AI layout proposal', 'AI 界面提案', 'AI 介面提案', 'AI によるレイアウトの提案'),
    proposalHint: pick(
      'AI-generated changes to this device only. You can undo after applying.',
      '仅修改本机界面。以下内容由 AI 提供，应用后可撤销。',
      '只會修改本機介面。以下內容由 AI 提供，套用後可復原。',
      'AI が提案した変更はこの端末のみに適用されます。適用後も元に戻せます。',
    ),
    add: pick('Add', '新增', '新增', '追加'),
    replaceControls: pick(
      'Replacing controls resets changed values',
      '替换原控件，改动项的值将重置',
      '替換原有控制項後，變更項目的值將重設',
      'コントロールを置き換えると、変更された項目の値がリセットされます',
    ),
    decline: pick('Decline', '拒绝', '拒絕', '拒否'),
    applyChanges: pick('Apply changes', '应用变更', '套用變更', '変更を適用'),

    usage: (period: number, days: number, uses: number) =>
      pick(
        `Opened ${uses} times on ${days} days in ${period} days`,
        `近 ${period} 天内有 ${days} 天打开过，共 ${uses} 次`,
        `近 ${period} 天內有 ${days} 天開啟過，共 ${uses} 次`,
        `過去${period}日間のうち${days}日間、計${uses}回開きました`,
      ),
    order: pick('Panels', '面板排序', '面板排序', 'パネルの順序'),
    apply: pick('Apply', '应用', '套用', '適用'),
    ignore: pick('Ignore', '忽略', '忽略', '無視'),
    later: pick('Later', '以后再说', '稍後再說', '後で'),
    stopSuggestions: pick('Stop suggesting order', '不再建议排序', '不再建議排序', '並べ替えの提案を停止'),
    restore: pick('Restore default UI', '恢复默认界面', '還原預設介面', '既定の画面に戻す'),
    undoRestore: pick('Undo restore', '撤销恢复', '復原還原操作', '復元を取り消す'),
    undoLayout: pick('Undo layout change', '撤销布局变更', '復原版面配置變更', 'レイアウトの変更を元に戻す'),
    restoreHint: pick(
      'Restore resets layout and pauses learning until resumed.',
      '恢复只改变布局并暂停学习，直到你主动继续。',
      '還原只會變更版面配置並暫停學習，直到你手動繼續。',
      '復元するとレイアウトだけがリセットされ、手動で再開するまで学習が一時停止します。',
    ),
    reload: pick('Reload', '重新读取', '重新載入', '再読み込み'),
    classic: pick(
      'Use classic layout, suspend blocks and learning',
      '使用原版布局，暂停区块及学习',
      '使用原始版面配置，暫停區塊及學習',
      '従来のレイアウトを使用し、ブロックと学習を一時停止する',
    ),
    adaptation: pick('Adaptation', '自适应', '自動調整', '自動調整'),
    blocks: pick('Blocks', '区块管理', '區塊管理', 'ブロック'),
    history: pick('History', '调整记录', '調整記錄', '変更履歴'),
    layouts: pick('Layouts', '布局方案', '版面配置方案', 'レイアウト'),
    mode: pick('Adaptation mode', '自适应模式', '自動調整模式', '自動調整モード'),
    off: pick('Off', '关闭', '關閉', 'オフ'),
    suggest: pick('Suggestions', '仅建议', '僅建議', '提案のみ'),
    automatic: pick('Automatic', '自动调整', '自動調整', '自動'),
    privacy: pick(
      'Daily local panel counts only. No input contents. Automatic sorting runs at startup, at most once a day.',
      '仅在本机按日统计面板打开次数和操作，不记录输入内容。自动排序只在下次启动时生效，每天最多一次。',
      '僅在本機按日統計面板開啟次數和操作，不記錄輸入內容。自動排序只在下次啟動時生效，每天最多一次。',
      'パネルを開いた回数と操作をこの端末だけで日ごとに集計します。入力内容は記録しません。自動並べ替えは次回起動時に、1 日 1 回まで実行されます。',
    ),
    resume: pick('Resume learning', '继续学习', '繼續學習', '学習を再開'),
    pause: pick('Pause learning', '暂停学习', '暫停學習', '学習を一時停止'),
    pinLayout: pick('Pin layout', '固定当前布局', '固定目前的版面配置', '現在のレイアウトを固定'),
    allowSort: pick(
      'Allow adjacent panel shortcuts to switch places',
      '允许面板菜单内相邻入口排序',
      '允許交換面板選單中相鄰捷徑的位置',
      'パネルメニューで隣り合うショートカットの入れ替えを許可する',
    ),
    scope: pick('Learning scope', '学习与调整范围', '學習與調整範圍', '学習と調整の対象'),
    currentSuggestion: pick('Current suggestion', '当前建议', '目前的建議', '現在の提案'),
    stopped: pick('Learning stopped', '学习已停止', '學習已停止', '学習は停止中です'),
    noSuggestion: (days: number, uses: number) =>
      pick(
        `No suggestion. Requires ${uses} opens over ${days} days and a clear preference.`,
        `暂无建议。至少需要 ${days} 天内累计 ${uses} 次打开，并且偏好差异明显。`,
        `目前沒有建議。需要在 ${days} 天內累計開啟至少 ${uses} 次，且偏好差異明顯。`,
        `現在、提案はありません。${days}日間で${uses}回以上開き、利用傾向に明確な差があると提案が表示されます。`,
      ),
    clearLearning: pick('Clear learning', '清除学习记录', '清除學習記錄', '学習履歴を消去'),
    resetAll: pick('Reset personalization', '重置全部界面个性化', '重設所有介面個人化設定', '個人設定をすべてリセット'),
    resetWarning: pick(
      'Erase learning, profiles, settings, layout and control values. Keep extensions. Irreversible.',
      '清除学习记录、布局方案和个性化设置，重置布局及控件值。保留扩展。无法撤销。',
      '清除學習記錄、版面配置方案和個人化設定，重設版面配置及控制項的值。保留擴充功能。此操作無法復原。',
      '学習履歴、保存したレイアウト、個人設定を消去し、レイアウトとコントロールの値をリセットします。拡張機能は残ります。この操作は取り消せません。',
    ),
    clearWarning: pick(
      'Permanently erase statistics and feedback. Keep layout.',
      '永久清除统计、建议与反馈。保留当前布局。',
      '永久清除統計資料、建議與意見回饋。保留目前的版面配置。',
      '統計、提案、フィードバックを完全に消去します。現在のレイアウトは保持されます。',
    ),
    confirmErase: pick('Confirm erase', '确认清除', '確認清除', '消去する'),
    noHistory: pick('No changes yet', '暂无调整记录', '暫無調整記錄', '変更履歴はありません'),
    auto: pick('Auto', '自动', '自動', '自動'),
    accepted: pick('Accepted', '接受', '已接受', '承諾済み'),
    undone: pick('Undone', '撤销', '已復原', '取り消し済み'),
    deferred: pick('Later', '稍后', '稍後', '保留'),
    ignored: pick('Ignored', '忽略', '已忽略', '無視済み'),
    restored: pick(
      'Layout restored, learning paused',
      '已恢复默认界面，学习已暂停',
      '已還原預設介面，學習已暫停',
      '既定の画面に戻し、学習を一時停止しました',
    ),
    updated: pick('Layout updated', '布局已更新', '版面配置已更新', 'レイアウトを更新しました'),

    saveLayout: pick('Save layout', '保存当前布局', '儲存目前的版面配置', '現在のレイアウトを保存'),
    saveHint: pick(
      'Save placement, visibility, sizes and pins. Switching keeps installed extensions and control values.',
      '保留入口位置、显示、尺寸与固定规则。切换方案不会安装扩展或更改控件值。',
      '保留捷徑位置、顯示狀態、尺寸與固定規則。切換方案不會安裝擴充功能或變更控制項的值。',
      '位置、表示状態、サイズ、固定設定を保存します。切り替えても拡張機能のインストールやコントロールの値の変更は行われません。',
    ),
    layoutName: pick('Name', '布局名称', '版面配置名稱', 'レイアウト名'),
    workspaceOnly: pick('This workspace', '仅当前项目', '僅目前的專案', 'このプロジェクトのみ'),
    saveProfile: pick('Save', '保存方案', '儲存方案', '保存'),
    project: pick('Project', '此项目', '此專案', 'このプロジェクト'),
    device: pick('Device', '本机', '本機', 'この端末'),
    switchProfile: pick('Switch', '切换', '切換', '切り替え'),
    remove: pick('Remove', '移除', '移除', '削除'),
    exportLayout: pick('Export layout', '导出当前布局', '匯出目前的版面配置', '現在のレイアウトをエクスポート'),
    importLayout: pick('Import layout', '导入布局', '匯入版面配置', 'レイアウトをインポート'),
    invalidLayout: pick(
      'Invalid, oversized or incompatible file. Choose a v1 layout.',
      '布局无效、过大或不兼容，请选择 v1 布局文件。',
      '版面配置無效、過大或不相容，請選擇 v1 版面配置檔案。',
      'ファイルが無効、サイズ超過、または非対応です。v1 のレイアウトファイルを選択してください。',
    ),
    compatible: pick('Compatible', '兼容性检查通过', '相容性檢查通過', '互換性を確認しました'),
    hidden: pick('hidden', '隐藏', '隱藏', '非表示'),
    pinned: pick('pinned', '固定', '固定', '固定済み'),
    missing: pick('missing', '缺失', '缺失', '見つかりません'),
    applyLayout: pick('Apply layout', '应用布局', '套用版面配置', 'レイアウトを適用'),
    failed: pick('Block failed', '区块异常', '區塊異常', 'ブロックでエラーが発生しました'),
  };
}

export const blockMessages = {
  en: messages('en'),
  zh: messages('zh'),
  zhHant: messages('zhHant'),
  ja: messages('ja'),
};
