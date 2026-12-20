package expo.modules.vlesstester

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * Опциональный Accessibility-помощник, строго ограниченный пакетом `com.v2raytun.android`.
 * Когда пользователь нажимает на узел в VLESS Checker, ставится одноразовая задача на 12 секунд:
 * - при необходимости вернуться на вкладку подключения (`tab_first`);
 * - раскрыть свернутый блок конфигураций (`layout_conf_tab`) или подписки (`btn_expand_sub`);
 * - найти узел по `tv_name` внутри `info_container` (при необходимости прокрутить вертикальный список);
 * - нажать на карточку узла (`info_container`);
 * - если туннель отключен, нажать `btn_switch` (если уже подключен, v2RayTun сам переподключается);
 * - если узел не найден, не плодить дубликаты через импорт, а вернуть статус `not_found`.
 * В простое сервис ничего не делает.
 */
class V2RayTunSwitchService : AccessibilityService() {
  enum class Mode { SWITCH_NODE, OPEN_BYPASS }
  enum class Phase { SEARCH, ENSURE_CONNECTED }

  data class SwitchTask(
    val name: String,
    val host: String,
    val raw: String,
    val expiresAtMs: Long,
    val mode: Mode = Mode.SWITCH_NODE,
    var phase: Phase = Phase.SEARCH,
    var tabClicked: Boolean = false,
    var backCount: Int = 0,
    var confExpanded: Boolean = false,
    var expandedSubKeys: MutableSet<String> = HashSet(),
    var emptyTicks: Int = 0,
    var wasConnectedBeforeClick: Boolean = false,
    var scrollCount: Int = 0,
    var scrollingUp: Boolean = false,
    var upScrollCount: Int = 0,
    var lastTreeSig: String = "",
    var clickedAtMs: Long = 0L,
    var sawTargetApp: Boolean = false,
    var leftTargetTicks: Int = 0,
    var bypassClickedTab: Boolean = false,
    var bypassClickedRouting: Boolean = false,
    var bypassClickedPerApp: Boolean = false,
    var bypassTypedSearch: Boolean = false,
  )

  data class SwitchStatus(
    val status: String, // idle | searching | switched | bypass_opened | imported | not_found | timeout
    val message: String,
    val at: Long,
  )

  companion object {
    const val TARGET_PKG = "com.v2raytun.android"
    private const val TASK_TIMEOUT_MS = 16_000L
    private const val BYPASS_TIMEOUT_MS = 30_000L
    private const val STEP_THROTTLE_MS = 350L
    private const val MAX_SCROLLS = 25

    private const val ID_TAB_FIRST = "com.v2raytun.android:id/tab_first"
    private const val ID_TAB_SECOND = "com.v2raytun.android:id/tab_second"
    private const val ID_TOOLBAR = "com.v2raytun.android:id/toolbar"
    private const val ID_BTN_SWITCH = "com.v2raytun.android:id/btn_switch"
    private const val ID_TEXT_STATUS = "com.v2raytun.android:id/text_status"
    private const val ID_LAYOUT_CONF_TAB = "com.v2raytun.android:id/layout_conf_tab"
    private const val ID_RECYCLER_CONF = "com.v2raytun.android:id/recycler_view_conf"
    private const val ID_INFO_CONTAINER = "com.v2raytun.android:id/info_container"
    private const val ID_TV_NAME = "com.v2raytun.android:id/tv_name"
    private const val ID_BTN_EXPAND_SUB = "com.v2raytun.android:id/btn_expand_sub"
    private const val ID_NAV_PAGER = "com.v2raytun.android:id/nav_host_fragment_activity_main"
    private const val ID_BTN_ROUTING = "com.v2raytun.android:id/btn_routing"
    private const val ID_BTN_PER_APP = "com.v2raytun.android:id/btn_per_app_proxy"
    private const val ID_SWITCH_PER_APP = "com.v2raytun.android:id/switch_per_app_proxy"
    private const val ID_SWITCH_BYPASS = "com.v2raytun.android:id/switch_bypass_apps"
    private const val ID_ET_SEARCH = "com.v2raytun.android:id/et_search"

    @Volatile var isRunning: Boolean = false
    @Volatile var activeInstance: V2RayTunSwitchService? = null
    @Volatile var pendingTask: SwitchTask? = null
    @Volatile var lastStatus: SwitchStatus? = null
    @Volatile var onStatusChanged: ((SwitchStatus) -> Unit)? = null

    fun arm(name: String, host: String, raw: String) {
      val cleanName = name.trim()
      val now = System.currentTimeMillis()
      pendingTask = SwitchTask(
        name = cleanName,
        host = host.trim(),
        raw = raw,
        expiresAtMs = now + TASK_TIMEOUT_MS,
      )
      emitStatus("searching", "Ищу в v2RayTun: ${cleanName.take(40)}")
      activeInstance?.kick()
    }

    fun armOpenBypass() {
      pendingTask = SwitchTask(
        name = "",
        host = "",
        raw = "",
        expiresAtMs = System.currentTimeMillis() + BYPASS_TIMEOUT_MS,
        mode = Mode.OPEN_BYPASS,
      )
      emitStatus("searching", "Открываю раздел обхода в v2RayTun…")
      activeInstance?.kick()
    }

    fun clear() {
      pendingTask = null
    }

    private fun emitStatus(status: String, message: String) {
      val s = SwitchStatus(status, message, System.currentTimeMillis())
      lastStatus = s
      try {
        onStatusChanged?.invoke(s)
      } catch (_: Exception) {}
    }

    fun openControlAction(ctx: Context, action: String): Boolean {
      return try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("v2raytun://control/$action")).apply {
          setPackage(TARGET_PKG)
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        ctx.startActivity(intent)
        true
      } catch (_: Exception) {
        false
      }
    }

    fun openImportFallback(ctx: Context, raw: String): Boolean {
      val candidates = listOf(
        "v2raytun://import/$raw",
        "v2raytun://import/${Uri.encode(raw)}",
      )
      for (u in candidates) {
        try {
          val intent = Intent(Intent.ACTION_VIEW, Uri.parse(u)).apply {
            setPackage(TARGET_PKG)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          ctx.startActivity(intent)
          return true
        } catch (_: Exception) {}
      }
      return try {
        val launch = ctx.packageManager.getLaunchIntentForPackage(TARGET_PKG)?.apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        if (launch != null) {
          ctx.startActivity(launch)
          true
        } else {
          false
        }
      } catch (_: Exception) {
        false
      }
    }

    private fun normalizeText(s: String): String =
      s.replace("\uFE0F", "")
        .replace("\u200D", "")
        .replace('\u00A0', ' ')
        .replace(Regex("\\s+"), " ")
        .trim()
        .lowercase()

    private fun stripLeadingDecorations(s: String): String {
      var idx = 0
      while (idx < s.length) {
        val cp = s.codePointAt(idx)
        val type = Character.getType(cp)
        val isLetterOrDigit = Character.isLetterOrDigit(cp)
        val isRegionalIndicator = cp in 0x1F1E6..0x1F1FF
        if (isLetterOrDigit && !isRegionalIndicator && type != Character.OTHER_SYMBOL.toInt()) {
          break
        }
        idx += Character.charCount(cp)
      }
      return normalizeText(s.substring(idx))
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private var scheduled = false
  private var lastStepMs = 0L

  private val tickRunnable = Runnable {
    scheduled = false
    try {
      step()
    } catch (_: Throwable) {
      pendingTask = null
    }
  }

  fun kick() {
    handler.post { scheduleStep(150L) }
  }

  override fun onServiceConnected() {
    super.onServiceConnected()
    activeInstance = this
    isRunning = true
    if (pendingTask != null) kick()
  }

  override fun onUnbind(intent: Intent?): Boolean {
    if (activeInstance === this) activeInstance = null
    isRunning = false
    handler.removeCallbacks(tickRunnable)
    scheduled = false
    return super.onUnbind(intent)
  }

  override fun onDestroy() {
    if (activeInstance === this) activeInstance = null
    isRunning = false
    handler.removeCallbacks(tickRunnable)
    scheduled = false
    super.onDestroy()
  }

  override fun onInterrupt() {
    handler.removeCallbacks(tickRunnable)
    scheduled = false
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    try {
      if (pendingTask == null) return
      val pkg = event?.packageName?.toString()
      if (pkg != null && pkg != TARGET_PKG) return
      scheduleStep(0L)
    } catch (_: Throwable) {}
  }

  private fun scheduleStep(minDelayMs: Long) {
    if (pendingTask == null || scheduled) return
    val elapsed = System.currentTimeMillis() - lastStepMs
    val waitMs = maxOf(minDelayMs, maxOf(0L, STEP_THROTTLE_MS - elapsed))
    scheduled = true
    handler.postDelayed(tickRunnable, waitMs)
  }

  private fun step() {
    val task = pendingTask ?: return
    lastStepMs = System.currentTimeMillis()

    if (lastStepMs > task.expiresAtMs) {
      pendingTask = null
      if (task.mode == Mode.OPEN_BYPASS) {
        emitStatus("timeout", "Откройте Настройки → Маршрутизация → Маршрутизация выбранных приложений")
        return
      }
      emitStatus("not_found", "Не найдено в списке v2RayTun (ссылка в буфере)")
      return
    }

    val root = rootInActiveWindow
    if (root == null || root.packageName?.toString() != TARGET_PKG) {
      if (task.sawTargetApp) {
        task.leftTargetTicks++
        if (task.leftTargetTicks >= 3) {
          pendingTask = null
          return
        }
      }
      scheduleStep(350L)
      return
    }
    task.sawTargetApp = true
    task.leftTargetTicks = 0

    if (task.mode == Mode.OPEN_BYPASS) {
      stepOpenBypass(root, task)
      return
    }

    when (task.phase) {
      Phase.SEARCH -> stepSearch(root, task)
      Phase.ENSURE_CONNECTED -> stepEnsureConnected(root, task)
    }
  }

  private fun findToolbarUpButton(all: List<AccessibilityNodeInfo>): AccessibilityNodeInfo? {
    val toolbar = all.firstOrNull { it.viewIdResourceName == ID_TOOLBAR } ?: return null
    for (i in 0 until toolbar.childCount) {
      val child = toolbar.getChild(i) ?: continue
      if (!child.isClickable || !child.isEnabled) continue
      val cls = child.className?.toString() ?: ""
      val desc = normalizeText(child.contentDescription?.toString() ?: "")
      if (
        cls.contains("ImageButton") ||
          desc.contains("navigate up") ||
          desc.contains("перейти вверх") ||
          desc.contains("назад")
      ) {
        return child
      }
    }
    return null
  }

  private fun stepOpenBypass(root: AccessibilityNodeInfo, task: SwitchTask) {
    val all = collectNodes(root)
    val onPerApp = all.any {
      it.viewIdResourceName == ID_SWITCH_PER_APP || it.viewIdResourceName == ID_SWITCH_BYPASS
    }
    if (onPerApp) {
      val etSearch = all.firstOrNull { it.viewIdResourceName == ID_ET_SEARCH }
      if (etSearch != null && !task.bypassTypedSearch) {
        val cur = normalizeText(etSearch.text?.toString() ?: "")
        if (cur.isEmpty() || cur == "search" || cur == "поиск") {
          val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "VLESS Checker")
          }
          etSearch.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
          etSearch.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        }
        task.bypassTypedSearch = true
        pendingTask = null
        emitStatus("bypass_opened", "Открыт раздел обхода в v2RayTun")
        return
      }
      if (etSearch == null) {
        scheduleStep(450L)
        return
      }
      pendingTask = null
      emitStatus("bypass_opened", "Открыт раздел обхода в v2RayTun")
      return
    }

    val btnPerApp = all.firstOrNull { it.viewIdResourceName == ID_BTN_PER_APP }
    if (btnPerApp != null && !task.bypassClickedPerApp) {
      task.bypassClickedPerApp = true
      task.emptyTicks = 0
      clickNearestClickable(btnPerApp)
      scheduleStep(450L)
      return
    }

    val btnRouting = all.firstOrNull { it.viewIdResourceName == ID_BTN_ROUTING }
    if (btnRouting != null && !task.bypassClickedRouting) {
      task.bypassClickedRouting = true
      task.emptyTicks = 0
      clickNearestClickable(btnRouting)
      scheduleStep(400L)
      return
    }

    val tabSecond = all.firstOrNull { it.viewIdResourceName == ID_TAB_SECOND }
    if (tabSecond != null && !tabSecond.isSelected && !task.bypassClickedTab) {
      task.bypassClickedTab = true
      task.emptyTicks = 0
      clickNearestClickable(tabSecond)
      scheduleStep(400L)
      return
    }

    if (tabSecond == null && btnRouting == null && btnPerApp == null) {
      task.emptyTicks++
      if (task.emptyTicks >= 2 && task.backCount < 2) {
        val upBtn = findToolbarUpButton(all)
        if (upBtn != null) {
          task.backCount++
          task.emptyTicks = 0
          upBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
          scheduleStep(450L)
          return
        }
      }
      scheduleStep(400L)
      return
    }

    scheduleStep(380L)
  }

  private fun collectNodes(root: AccessibilityNodeInfo): List<AccessibilityNodeInfo> {
    val out = ArrayList<AccessibilityNodeInfo>(128)
    val stack = ArrayDeque<AccessibilityNodeInfo>()
    stack.addLast(root)
    while (stack.isNotEmpty() && out.size < 2500) {
      val n = stack.removeLast()
      out.add(n)
      val count = n.childCount
      for (i in count - 1 downTo 0) {
        val c = n.getChild(i) ?: continue
        stack.addLast(c)
      }
    }
    return out
  }

  private fun clickNearestClickable(node: AccessibilityNodeInfo): Boolean {
    var cur: AccessibilityNodeInfo? = node
    var depth = 0
    while (cur != null && depth < 6) {
      if (cur.isClickable && cur.isEnabled) {
        if (cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
      }
      cur = cur.parent
      depth++
    }
    return node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
  }

  private fun boundsKey(node: AccessibilityNodeInfo): String {
    val r = Rect()
    node.getBoundsInScreen(r)
    return "${r.left},${r.top},${r.right},${r.bottom}"
  }

  private fun hasDescendantWithId(
    node: AccessibilityNodeInfo?,
    viewId: String,
    maxNodes: Int = 250,
  ): Boolean {
    if (node == null) return false
    val stack = ArrayDeque<AccessibilityNodeInfo>()
    stack.addLast(node)
    var seen = 0
    while (stack.isNotEmpty() && seen < maxNodes) {
      val cur = stack.removeLast()
      seen++
      if (cur.viewIdResourceName == viewId) return true
      val count = cur.childCount
      for (i in count - 1 downTo 0) {
        val c = cur.getChild(i) ?: continue
        stack.addLast(c)
      }
    }
    return false
  }

  private fun findTextDescendantsById(
    node: AccessibilityNodeInfo?,
    viewId: String,
    maxNodes: Int = 40,
  ): List<AccessibilityNodeInfo> {
    if (node == null) return emptyList()
    val direct = try {
      node.findAccessibilityNodeInfosByViewId(viewId)
    } catch (_: Exception) {
      null
    }
    if (!direct.isNullOrEmpty()) return direct
    val out = ArrayList<AccessibilityNodeInfo>(4)
    val stack = ArrayDeque<AccessibilityNodeInfo>()
    stack.addLast(node)
    var seen = 0
    while (stack.isNotEmpty() && seen < maxNodes) {
      val cur = stack.removeLast()
      seen++
      if (cur.viewIdResourceName == viewId) out.add(cur)
      val count = cur.childCount
      for (i in count - 1 downTo 0) {
        val c = cur.getChild(i) ?: continue
        stack.addLast(c)
      }
    }
    return out
  }

  private fun findServerMatch(
    root: AccessibilityNodeInfo,
    normFull: String,
    normNoEmoji: String,
    hostToken: String,
    useHostFallback: Boolean,
  ): Pair<AccessibilityNodeInfo, AccessibilityNodeInfo>? {
    val containers = try {
      root.findAccessibilityNodeInfosByViewId(ID_INFO_CONTAINER)
    } catch (_: Exception) {
      null
    } ?: return null
    if (containers.isEmpty()) return null

    var partialHit: Pair<AccessibilityNodeInfo, AccessibilityNodeInfo>? = null
    for (container in containers) {
      val nameNodes = findTextDescendantsById(container, ID_TV_NAME, 40)
      if (nameNodes.isEmpty()) continue
      val exact = findExactMatch(nameNodes, normFull, normNoEmoji)
      if (exact != null) return container to exact
      if (partialHit == null) {
        val partial = findPartialMatch(nameNodes, normFull, normNoEmoji, hostToken, useHostFallback)
        if (partial != null) partialHit = container to partial
      }
    }
    return partialHit
  }

  private fun findExactMatch(
    nodes: List<AccessibilityNodeInfo>,
    normFull: String,
    normNoEmoji: String,
  ): AccessibilityNodeInfo? {
    for (n in nodes) {
      if (n.isEditable) continue
      val cls = n.className?.toString() ?: ""
      if (cls.contains("EditText")) continue
      val tRaw = n.text?.toString() ?: ""
      val dRaw = n.contentDescription?.toString() ?: ""
      if (tRaw.isEmpty() && dRaw.isEmpty()) continue
      val t = normalizeText(tRaw)
      val d = normalizeText(dRaw)
      val tStripped = stripLeadingDecorations(tRaw)
      val dStripped = stripLeadingDecorations(dRaw)
      val isExact =
        (normFull.isNotEmpty() && (t == normFull || d == normFull)) ||
          (normNoEmoji.length >= 3 && (tStripped == normNoEmoji || dStripped == normNoEmoji))
      if (isExact) return n
    }
    return null
  }

  private fun findPartialMatch(
    nodes: List<AccessibilityNodeInfo>,
    normFull: String,
    normNoEmoji: String,
    hostToken: String,
    useHostFallback: Boolean,
  ): AccessibilityNodeInfo? {
    for (n in nodes) {
      if (n.isEditable) continue
      val cls = n.className?.toString() ?: ""
      if (cls.contains("EditText")) continue
      val tRaw = n.text?.toString() ?: ""
      val dRaw = n.contentDescription?.toString() ?: ""
      if (tRaw.isEmpty() && dRaw.isEmpty()) continue
      val t = normalizeText(tRaw)
      val d = normalizeText(dRaw)
      val isSub =
        (normFull.length >= 4 && (t.contains(normFull) || d.contains(normFull))) ||
          (normNoEmoji.length >= 4 && (t.contains(normNoEmoji) || d.contains(normNoEmoji))) ||
          (useHostFallback && (t.contains(hostToken) || d.contains(hostToken)))
      if (isSub) return n
    }
    return null
  }

  private fun isDisconnectedStatus(text: String): Boolean {
    val s = normalizeText(text)
    if (s.isEmpty()) return false
    return s.contains("not connected") ||
      s.contains("disconnected") ||
      s.contains("tap to connect") ||
      s.contains("не подключено") ||
      s.contains("отключено") ||
      s.contains("нажмите для подключения") ||
      s.contains("нажмите, чтобы подключиться")
  }

  private fun isConnectedStatus(text: String): Boolean {
    val s = normalizeText(text)
    if (s.isEmpty() || isDisconnectedStatus(s)) return false
    return s.contains("connected") ||
      s.contains("connecting") ||
      s.contains("подключено") ||
      s.contains("подключение") ||
      s.contains("disconnect") ||
      s.contains("отключить")
  }

  private fun findBestMatch(
    nodes: List<AccessibilityNodeInfo>,
    normFull: String,
    normNoEmoji: String,
    hostToken: String,
    useHostFallback: Boolean,
  ): AccessibilityNodeInfo? {
    var partialMatch: AccessibilityNodeInfo? = null
    for (n in nodes) {
      if (n.isEditable) continue
      val cls = n.className?.toString() ?: ""
      if (cls.contains("EditText")) continue
      val tRaw = n.text?.toString() ?: ""
      val dRaw = n.contentDescription?.toString() ?: ""
      if (tRaw.isEmpty() && dRaw.isEmpty()) continue
      val t = normalizeText(tRaw)
      val d = normalizeText(dRaw)
      val tStripped = stripLeadingDecorations(tRaw)
      val dStripped = stripLeadingDecorations(dRaw)

      val isExact =
        (normFull.isNotEmpty() && (t == normFull || d == normFull)) ||
          (normNoEmoji.length >= 3 && (tStripped == normNoEmoji || dStripped == normNoEmoji))
      if (isExact) return n

      if (partialMatch == null) {
        val isSub =
          (normFull.length >= 4 && (t.contains(normFull) || d.contains(normFull))) ||
            (normNoEmoji.length >= 4 && (t.contains(normNoEmoji) || d.contains(normNoEmoji))) ||
            (useHostFallback && (t.contains(hostToken) || d.contains(hostToken)))
        if (isSub) partialMatch = n
      }
    }
    return partialMatch
  }

  private fun stepSearch(root: AccessibilityNodeInfo, task: SwitchTask) {
    val all = collectNodes(root)
    val normFull = normalizeText(task.name)
    val normNoEmoji = stripLeadingDecorations(task.name)
    val hostToken = task.host.lowercase()
    val useHostFallback = normFull.length < 3 && hostToken.length >= 4

    val tabFirst = all.firstOrNull { it.viewIdResourceName == ID_TAB_FIRST }
    val btnSwitch = all.firstOrNull { it.viewIdResourceName == ID_BTN_SWITCH }
    val directTvNames = try {
      root.findAccessibilityNodeInfosByViewId(ID_TV_NAME)
    } catch (_: Exception) {
      null
    }
    val tvNameNodes = if (!directTvNames.isNullOrEmpty()) {
      directTvNames
    } else {
      all.filter { it.viewIdResourceName == ID_TV_NAME }
    }

    val infoContainers = try {
      root.findAccessibilityNodeInfosByViewId(ID_INFO_CONTAINER)
    } catch (_: Exception) {
      null
    }.orEmpty()
    val expandBtns = try {
      root.findAccessibilityNodeInfosByViewId(ID_BTN_EXPAND_SUB)
    } catch (_: Exception) {
      null
    }.orEmpty()

    // 0a. Если v2RayTun открыт на вложенном экране настроек, возвращаемся стрелкой toolbar
    if (tabFirst == null && btnSwitch == null && infoContainers.isEmpty() && tvNameNodes.isEmpty()) {
      task.emptyTicks++
      if (task.emptyTicks >= 2 && task.backCount < 2) {
        val upBtn = findToolbarUpButton(all)
        if (upBtn != null) {
          task.backCount++
          task.emptyTicks = 0
          upBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
          scheduleStep(450L)
          return
        }
      }
      scheduleStep(400L)
      return
    }

    // 0b. Если активна не вкладка подключения (например, Настройки), переключаемся на tab_first
    if (tabFirst != null && !tabFirst.isSelected && !task.tabClicked) {
      task.tabClicked = true
      clickNearestClickable(tabFirst)
      scheduleStep(380L)
      return
    }

    // 1. Поиск целевого узла строго внутри карточек серверов (info_container), не задевая заголовки подписок
    val serverHit = findServerMatch(root, normFull, normNoEmoji, hostToken, useHostFallback)
    val clickTarget = if (serverHit != null) {
      serverHit.first
    } else if (infoContainers.isEmpty() && tvNameNodes.isNotEmpty() && expandBtns.isEmpty()) {
      findBestMatch(tvNameNodes, normFull, normNoEmoji, hostToken, useHostFallback)
    } else {
      null
    }
    if (clickTarget != null) {
      val statusText = all.firstOrNull { it.viewIdResourceName == ID_TEXT_STATUS }?.text?.toString() ?: ""
      task.wasConnectedBeforeClick = isConnectedStatus(statusText)
      try {
        clickTarget.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.id)
      } catch (_: Exception) {}
      clickNearestClickable(clickTarget)
      task.phase = Phase.ENSURE_CONNECTED
      task.clickedAtMs = System.currentTimeMillis()
      scheduleStep(700L)
      return
    }

    // 2. Раскрываем свернутую секцию CONFIGURATIONS (layout_conf_tab)
    if (!task.confExpanded) {
      val confTab = all.firstOrNull { it.viewIdResourceName == ID_LAYOUT_CONF_TAB }
      val confList = all.firstOrNull { it.viewIdResourceName == ID_RECYCLER_CONF }
      if (confTab != null && (confList == null || confList.childCount == 0)) {
        task.confExpanded = true
        clickNearestClickable(confTab)
        scheduleStep(380L)
        return
      }
    }

    // 3. Раскрываем свернутые группы подписок (btn_expand_sub): в item_recycler_sub есть свой tv_name,
    // поэтому наличие серверов проверяем строго по info_container (а не по tv_name).
    val subButtons = if (expandBtns.isNotEmpty()) {
      expandBtns
    } else {
      all.filter { it.viewIdResourceName == ID_BTN_EXPAND_SUB }
    }
    for (btn in subButtons) {
      val headerTitle = findTextDescendantsById(btn.parent, ID_TV_NAME, 20)
        .firstOrNull()
        ?.text
        ?.toString()
        ?.let { normalizeText(it) }
        .orEmpty()
      val subKey = if (headerTitle.isNotEmpty()) "t:$headerTitle" else "b:${boundsKey(btn)}"
      if (task.expandedSubKeys.contains(subKey)) continue
      val container = btn.parent?.parent ?: btn.parent
      val hasServers = hasDescendantWithId(container, ID_INFO_CONTAINER, 250)
      if (!hasServers) {
        task.expandedSubKeys.add(subKey)
        try {
          btn.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_SHOW_ON_SCREEN.id)
        } catch (_: Exception) {}
        clickNearestClickable(btn)
        scheduleStep(450L)
        return
      }
    }

    // Даем списку короткое время дорендериться перед скроллом
    if (infoContainers.isEmpty() && tvNameNodes.isEmpty() && task.emptyTicks < 2) {
      task.emptyTicks++
      scheduleStep(350L)
      return
    }

    // 4. Прокручиваем только вертикальный список (не трогаем горизонтальный ViewPager2)
    val sigSource = if (infoContainers.isNotEmpty()) infoContainers else if (tvNameNodes.isNotEmpty()) tvNameNodes else all
    val treeSig = if (sigSource.isNotEmpty()) {
      val first = sigSource.first()
      val last = sigSource.last()
      val firstName = findTextDescendantsById(first, ID_TV_NAME, 12).firstOrNull()?.text?.toString() ?: first.text?.toString() ?: ""
      val lastName = findTextDescendantsById(last, ID_TV_NAME, 12).firstOrNull()?.text?.toString() ?: last.text?.toString() ?: ""
      "${sigSource.size}|${subButtons.size}|$firstName|${boundsKey(first)}|$lastName|${boundsKey(last)}"
    } else {
      ""
    }
    val scrollable = all.firstOrNull { n ->
      n.isScrollable && (n.className?.toString()?.contains("ScrollView") == true)
    } ?: all.filter { n ->
      n.isScrollable &&
        (n.parent?.className?.toString()?.contains("ViewPager") != true) &&
        (n.parent?.viewIdResourceName != ID_NAV_PAGER)
    }.maxByOrNull { it.childCount }

    if (scrollable != null) {
      if (!task.scrollingUp) {
        if (task.scrollCount < MAX_SCROLLS && treeSig != task.lastTreeSig) {
          task.lastTreeSig = treeSig
          task.scrollCount++
          if (scrollable.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)) {
            scheduleStep(380L)
            return
          }
        }
        // Дошли до низа, разворачиваемся и просматриваем список вверх
        task.scrollingUp = true
        task.lastTreeSig = ""
      }
      if (task.scrollingUp && task.upScrollCount < MAX_SCROLLS && treeSig != task.lastTreeSig) {
        task.lastTreeSig = treeSig
        task.upScrollCount++
        if (scrollable.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)) {
          scheduleStep(380L)
          return
        }
      }
    }

    // 5. Узел не найден ни вниз, ни вверх: не добавляем дубликат через импорт, просим обновить подписку
    if (
      scrollable == null ||
      (task.scrollingUp && (task.upScrollCount >= MAX_SCROLLS || treeSig == task.lastTreeSig))
    ) {
      pendingTask = null
      emitStatus("not_found", "Не найдено в списке v2RayTun (ссылка в буфере)")
      return
    }

    scheduleStep(380L)
  }

  private fun stepEnsureConnected(root: AccessibilityNodeInfo, task: SwitchTask) {
    val all = collectNodes(root)
    val statusNode = all.firstOrNull { it.viewIdResourceName == ID_TEXT_STATUS }
    val statusText = statusNode?.text?.toString() ?: ""

    var seesConnected = isConnectedStatus(statusText)
    var seesDisconnected = isDisconnectedStatus(statusText)

    if (!seesConnected && !seesDisconnected) {
      for (n in all) {
        val combo = "${n.text ?: ""} ${n.contentDescription ?: ""}".trim()
        if (combo.isEmpty()) continue
        if (isConnectedStatus(combo)) seesConnected = true
        if (isDisconnectedStatus(combo)) seesDisconnected = true
      }
    }

    val btnSwitch = all.firstOrNull { it.viewIdResourceName == ID_BTN_SWITCH }

    if (seesDisconnected && !seesConnected && !task.wasConnectedBeforeClick) {
      val clicked = btnSwitch != null && clickNearestClickable(btnSwitch)
      if (!clicked) {
        openControlAction(this, "start")
      }
    } else if (!seesConnected && !seesDisconnected && !task.wasConnectedBeforeClick) {
      // Если статус не считался, на всякий случай не дергаем уже активный туннель
      if (btnSwitch != null) {
        clickNearestClickable(btnSwitch)
      }
    }
    // Если туннель уже был подключен, v2RayTun автоматически переподключается при нажатии на другой узел.

    pendingTask = null
    emitStatus("switched", "Переключено в v2RayTun: ${task.name.take(36)}")
  }
}
