import ExpoModulesCore
import UIKit

private final class WorkspaceTabBar: UITabBar {
  var onContentLayout: ((CGRect) -> Void)?
  var preferredWidth: CGFloat? {
    didSet {
      guard preferredWidth != oldValue else { return }
      invalidateIntrinsicContentSize()
      setNeedsLayout()
    }
  }
  var onAddPointerInteraction: ((UIPointerInteraction) -> Void)?

  override func addInteraction(_ interaction: any UIInteraction) {
    super.addInteraction(interaction)
    if let pointerInteraction = interaction as? UIPointerInteraction {
      onAddPointerInteraction?(pointerInteraction)
    }
  }

  override var intrinsicContentSize: CGSize {
    var size = super.intrinsicContentSize
    if let preferredWidth, preferredWidth > 0 {
      size.width = preferredWidth
    }
    return size
  }

  override func sizeThatFits(_ size: CGSize) -> CGSize {
    var fitted = super.sizeThatFits(size)
    if let preferredWidth, preferredWidth > 0 {
      fitted.width = size.width > 0 ? min(size.width, preferredWidth) : preferredWidth
    }
    return fitted
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    // iOS 26.6 doesn't copy item identifiers onto its tab buttons; the bar holds no other controls.
    let identified = tabButtons(in: self) { $0.accessibilityIdentifier?.hasPrefix("workspace-tab-") == true }
    let candidates = identified.isEmpty ? tabButtons(in: self) { _ in true } : identified
    // Pressing a tab adds a magnified copy of the row for the glass lens, without identifiers.
    // Sizing compose from it leaves compose enlarged until the bar lays out again.
    // The copy is many points larger; the tolerance only absorbs conversion rounding.
    let buttons = candidates.filter {
      let size = convert($0.bounds, from: $0).size
      return abs(size.width - $0.bounds.width) < 1 && abs(size.height - $0.bounds.height) < 1
    }
    let row = buttons.reduce(CGRect.null) { $0.union(convert($1.bounds, from: $1)) }
    if !row.isNull { onContentLayout?(row) }
  }

  override func safeAreaInsetsDidChange() {
    super.safeAreaInsetsDidChange()
    invalidateIntrinsicContentSize()
  }

  private func tabButtons(in view: UIView, matching match: (UIView) -> Bool) -> [UIView] {
    view.subviews.filter { !$0.isHidden }.flatMap { subview in
      if subview is UIControl, match(subview) { return [subview] }
      return tabButtons(in: subview, matching: match)
    }
  }
}

final class T3SidebarTabBarView: ExpoView, UITabBarDelegate {
  let onSelectionChange = EventDispatcher()
  let onCompose = EventDispatcher()
  private let tabBar = WorkspaceTabBar()
  private let composeButton = UIButton(type: .system)
  private lazy var tabBarLeading = tabBar.leadingAnchor.constraint(equalTo: leadingAnchor)
  private lazy var tabBarTrailing = tabBar.trailingAnchor.constraint(equalTo: trailingAnchor)
  private lazy var tabBarCenterX = tabBar.centerXAnchor.constraint(equalTo: centerXAnchor)
  private lazy var tabBarWidth = tabBar.widthAnchor.constraint(equalToConstant: 0)
  private var reapplyGeneration: UInt = 0
  private var itemsByTab: [String: UITabBarItem] = [:]
  private let disabledPointerInteractions = NSHashTable<UIPointerInteraction>.weakObjects()
  var tabs = ["threads", "pullRequests", "issues", "usage", "settings"] {
    didSet { if tabs != oldValue { updateItems() } }
  }
  var selectedTab = "threads" { didSet { updateSelection() } }
  var tabLabels: [String: String] = [:] {
    didSet { itemsByTab.forEach { tab, item in item.accessibilityLabel = tabLabels[tab] } }
  }
  var selectedColor: UIColor = .systemBlue { didSet { tabBar.tintColor = selectedColor } }
  var preferredWidth: CGFloat = 0 {
    didSet {
      guard abs(preferredWidth - oldValue) > 0.5 else { return }
      applyBarWidthConstraints()
    }
  }
  var compact = false {
    didSet {
      applyBarWidthConstraints()
    }
  }
  var showsCompose = false {
    didSet {
      composeButton.isHidden = !showsCompose
      applyBarWidthConstraints()
    }
  }
  var composeLabel = "" {
    didSet { composeButton.accessibilityLabel = composeLabel }
  }
  var appearance = "light" {
    didSet { overrideUserInterfaceStyle = appearance == "dark" ? .dark : .light }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    tabBar.itemPositioning = .fill
    // iPad's regular bar uses a compressed inline row even with fill positioning.
    // This floating sidebar control needs the same full-size items as a phone bar.
    if #available(iOS 17.0, *) {
      tabBar.traitOverrides.horizontalSizeClass = .compact
    }
    tabBar.delegate = self
    tabBar.translatesAutoresizingMaskIntoConstraints = false
    addSubview(tabBar)
    tabBar.bottomAnchor.constraint(equalTo: bottomAnchor).isActive = true
    applyBarWidthConstraints()
    // UIKit's floating row changes with window geometry. Follow its laid-out items
    // instead of estimating their position from a second set of safe-area updates.
    tabBar.onContentLayout = { [weak self] frame in self?.layoutCompose(alongside: frame) }
    tabBar.onAddPointerInteraction = { [weak self] interaction in
      guard let self, self.window == nil else { return }
      self.disablePointerInteraction(interaction)
    }
    composeButton.addAction(UIAction { [weak self] _ in self?.onCompose() }, for: .touchUpInside)
    composeButton.isHidden = true
    addSubview(composeButton)
    configureCompose()
    prepareItems()
    updateItems()
  }

  private func configureCompose() {
    var configuration: UIButton.Configuration
    if #available(iOS 26.0, *) {
      configuration = .glass()
    } else {
      configuration = .gray()
    }
    configuration.cornerStyle = .capsule
    configuration.baseForegroundColor = .label
    configuration.image = tabIcon(UIImage(systemName: "square.and.pencil"))
    // square.and.pencil sits about 1 pt below the center of its image; the tab symbols do not.
    configuration.contentInsets.bottom += 2
    composeButton.configuration = configuration
  }

  private func prepareItems() {
    let iconBundle = Bundle(for: Self.self).url(forResource: "T3NativeControlIcons", withExtension: "bundle").flatMap(Bundle.init(url:))
    let pullRequestIcon = UIImage(named: "pull-request", in: iconBundle, compatibleWith: nil)?.withRenderingMode(.alwaysTemplate)
    let issueIcon = UIImage(named: "issue", in: iconBundle, compatibleWith: nil)?.withRenderingMode(.alwaysTemplate)
    let symbols = [
      "threads": "text.bubble", "bots": "person.2", "workflows": "point.3.connected.trianglepath.dotted",
      "usage": "chart.bar.xaxis", "settings": "gearshape",
    ]
    for tab in ["threads", "bots", "pullRequests", "issues", "workflows", "usage", "settings"] {
      let icon = tab == "pullRequests" ? pullRequestIcon : tab == "issues" ? issueIcon : UIImage(systemName: symbols[tab] ?? "circle")
      let item = UITabBarItem(title: nil, image: tabIcon(icon), tag: 0)
      item.accessibilityIdentifier = "workspace-tab-\(tab)"
      if tab == "threads" {
        item.selectedImage = tabIcon(UIImage(systemName: "text.bubble.fill"))
      } else if tab == "bots" {
        item.selectedImage = tabIcon(UIImage(systemName: "person.2.fill"))
      }
      itemsByTab[tab] = item
    }
  }

  private func applyBarWidthConstraints() {
    if preferredWidth > 0, !showsCompose {
      let targetWidth = bounds.width > 0 ? min(bounds.width, preferredWidth) : preferredWidth
      NSLayoutConstraint.deactivate([tabBarLeading, tabBarTrailing])
      tabBarWidth.constant = targetWidth
      tabBar.preferredWidth = targetWidth
      NSLayoutConstraint.activate([tabBarCenterX, tabBarWidth])
    } else {
      NSLayoutConstraint.deactivate([tabBarCenterX, tabBarWidth])
      tabBar.preferredWidth = nil
      tabBarTrailing.constant = showsCompose ? (compact ? -64 : -74) : 0
      NSLayoutConstraint.activate([tabBarLeading, tabBarTrailing])
    }
    tabBar.invalidateIntrinsicContentSize()
    tabBar.setNeedsLayout()
    setNeedsLayout()
  }

  private func updateItems() {
    tabBar.items = tabs.enumerated().compactMap { index, tab in
      guard let item = itemsByTab[tab] else { return nil }
      item.tag = index
      return item
    }
    tabBar.invalidateIntrinsicContentSize()
    tabBar.setNeedsLayout()
    updateSelection()
  }

  private func layoutCompose(alongside frame: CGRect) {
    guard showsCompose, frame.height > 0 else { return }
    let row = convert(frame, from: tabBar)
    let size = row.height + 8
    let x = effectiveUserInterfaceLayoutDirection == .rightToLeft ? row.minX - 16 - size : row.maxX + 16
    let nextFrame = CGRect(x: x, y: row.midY - size / 2, width: size, height: size)
    guard composeButton.frame != nextFrame else { return }
    UIView.performWithoutAnimation {
      composeButton.frame = nextFrame
    }
  }

  override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
    guard !isHidden, isUserInteractionEnabled, alpha >= 0.01 else { return nil }
    if showsCompose, let target = composeButton.hitTest(convert(point, to: composeButton), with: event) {
      return target
    }
    return tabBar.hitTest(convert(point, to: tabBar), with: event)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if preferredWidth > 0, !showsCompose {
      let targetWidth = bounds.width > 0 ? min(bounds.width, preferredWidth) : preferredWidth
      if abs(tabBarWidth.constant - targetWidth) > 0.5 || tabBar.preferredWidth != targetWidth {
        tabBarWidth.constant = targetWidth
        tabBar.preferredWidth = targetWidth
        tabBar.invalidateIntrinsicContentSize()
        tabBar.setNeedsLayout()
      }
    }
  }

  override func willMove(toWindow newWindow: UIWindow?) {
    // UIKit's floating UITabBar leaves its pointer interaction's hover driver active after the bar
    // leaves the window; the next hover update builds UIPreviewTarget(container: tabBar) and aborts.
    if newWindow == nil {
      disableTabBarPointerInteractions()
    }
    super.willMove(toWindow: newWindow)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    reapplyGeneration &+= 1
    applyBarWidthConstraints()
    if window != nil {
      restorePointerInteractions()
    } else {
      disableTabBarPointerInteractions()
    }
    updateSelection()
    guard window != nil, preferredWidth > 0, !showsCompose else { return }
    let generation = reapplyGeneration
    // Re-clamp after UIKit pop/tab transitions finish so Liquid Glass bars stay at compact width.
    DispatchQueue.main.async { [weak self] in
      guard let self, self.reapplyGeneration == generation, self.window != nil else { return }
      self.applyBarWidthConstraints()
      self.tabBar.layoutIfNeeded()
      self.updateSelection()
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.38) { [weak self] in
      guard let self, self.reapplyGeneration == generation, self.window != nil else { return }
      self.applyBarWidthConstraints()
      self.tabBar.layoutIfNeeded()
      self.updateSelection()
    }
  }

  private func disableTabBarPointerInteractions() {
    for case let interaction as UIPointerInteraction in tabBar.interactions {
      disablePointerInteraction(interaction)
    }
  }

  private func disablePointerInteraction(_ interaction: UIPointerInteraction) {
    guard interaction.isEnabled else { return }
    interaction.isEnabled = false
    disabledPointerInteractions.add(interaction)
  }

  private func restorePointerInteractions() {
    // Skip interactions UIKit removed or moved while the bar was detached.
    for interaction in disabledPointerInteractions.allObjects where interaction.view === tabBar {
      interaction.isEnabled = true
    }
    disabledPointerInteractions.removeAllObjects()
  }

  // Give symbols and bitmap assets the same image box; UIKit otherwise scales symbols independently.
  private func tabIcon(_ image: UIImage?) -> UIImage? {
    guard let image else { return nil }
    let canvas = CGSize(width: 28, height: 28)
    let scale = min(24 / image.size.width, 24 / image.size.height)
    let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
    return UIGraphicsImageRenderer(size: canvas).image { _ in
      image.draw(in: CGRect(x: (canvas.width - size.width) / 2, y: (canvas.height - size.height) / 2, width: size.width, height: size.height))
    }.withRenderingMode(.alwaysTemplate)
  }

  private func updateSelection() {
    guard let item = itemsByTab[selectedTab], tabBar.items?.contains(item) == true else { return }
    guard tabBar.selectedItem !== item else { return }
    tabBar.selectedItem = item
  }

  func tabBar(_ tabBar: UITabBar, didSelect item: UITabBarItem) {
    guard tabs.indices.contains(item.tag) else { return }
    onSelectionChange(["tab": tabs[item.tag]])
  }
}

/// Keeps a nested UITabBarController's system tab bar hidden across iOS 26/27 `setTabs(_:animated:)`
/// updates, tab switches, and stack push/pop returns when JS hides the host bar for `WorkspaceTabDock`.
final class T3TabBarVisibilityGuardView: ExpoView {
  private weak var observedController: UITabBarController?
  private var tabBarHiddenObservation: NSKeyValueObservation?
  private var tabBarAlphaObservation: NSKeyValueObservation?
  private var enforceGeneration: UInt = 0
  private var forcedHidden = false
  private var isApplying = false

  var tabBarHidden = false {
    didSet {
      guard tabBarHidden != oldValue else { return }
      if tabBarHidden {
        enforceTabBarHidden(forceReset: false)
        scheduleEnforce(forceReset: true)
      } else {
        releaseTabBarHidden()
      }
    }
  }

  var tabsKey = "" {
    didSet {
      guard tabsKey != oldValue, tabBarHidden else { return }
      // `RNSTabsHostComponentView` applies `setTabs(_:animated:)` and UIKit runs push/pop
      // transitions asynchronously; re-enforce after the transition settles.
      scheduleEnforce(forceReset: true)
    }
  }

  deinit {
    MainActor.assumeIsolated {
      tabBarHiddenObservation?.invalidate()
      tabBarHiddenObservation = nil
      tabBarAlphaObservation?.invalidate()
      tabBarAlphaObservation = nil
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      enforceGeneration &+= 1
      tabBarHiddenObservation?.invalidate()
      tabBarHiddenObservation = nil
      tabBarAlphaObservation?.invalidate()
      tabBarAlphaObservation = nil
      return
    }
    if tabBarHidden {
      enforceTabBarHidden(forceReset: false)
      scheduleEnforce(forceReset: true)
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if window != nil, tabBarHidden {
      enforceTabBarHidden(forceReset: false)
    }
  }

  private func scheduleEnforce(forceReset: Bool) {
    enforceGeneration &+= 1
    let generation = enforceGeneration
    DispatchQueue.main.async { [weak self] in
      guard let self, self.enforceGeneration == generation, self.window != nil, self.tabBarHidden
      else { return }
      self.enforceTabBarHidden(forceReset: forceReset)
    }
    let followUps: [(TimeInterval, Bool)] = [(0.15, false), (0.42, forceReset)]
    for (delay, shouldForceReset) in followUps {
      DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
        guard let self, self.enforceGeneration == generation, self.window != nil, self.tabBarHidden
        else { return }
        self.enforceTabBarHidden(forceReset: shouldForceReset)
      }
    }
  }

  private func resolveTabBarController() -> UITabBarController? {
    if let observedController, observedController.viewIfLoaded?.isDescendant(of: self) == true {
      return observedController
    }
    guard let found = findTabBarController(in: self) else { return nil }
    observedController = found
    observeTabBar(of: found)
    return found
  }

  private func findTabBarController(in view: UIView) -> UITabBarController? {
    for subview in view.subviews {
      if let controller = subview.next as? UITabBarController {
        return controller
      }
      if let found = findTabBarController(in: subview) {
        return found
      }
    }
    return nil
  }

  private func observeTabBar(of controller: UITabBarController) {
    tabBarHiddenObservation?.invalidate()
    tabBarAlphaObservation?.invalidate()
    guard tabBarHidden else {
      tabBarHiddenObservation = nil
      tabBarAlphaObservation = nil
      return
    }
    tabBarHiddenObservation = controller.tabBar.observe(\.isHidden, options: [.new]) {
      [weak self] _, _ in
      MainActor.assumeIsolated {
        guard let self, self.tabBarHidden, !self.isApplying else { return }
        self.enforceTabBarHidden(forceReset: false)
        self.scheduleEnforce(forceReset: false)
      }
    }
    tabBarAlphaObservation = controller.tabBar.observe(\.alpha, options: [.new]) {
      [weak self] _, _ in
      MainActor.assumeIsolated {
        guard let self, self.tabBarHidden, !self.isApplying else { return }
        self.enforceTabBarHidden(forceReset: false)
        self.scheduleEnforce(forceReset: false)
      }
    }
  }

  private func enforceTabBarHidden(forceReset: Bool) {
    guard tabBarHidden, !isApplying, let controller = resolveTabBarController() else { return }
    if tabBarHiddenObservation == nil || tabBarAlphaObservation == nil {
      observeTabBar(of: controller)
    }
    isApplying = true
    defer { isApplying = false }
    UIView.performWithoutAnimation {
      if #available(iOS 18.0, *) {
        if !controller.isTabBarHidden {
          controller.setTabBarHidden(true, animated: false)
        } else if forceReset || !controller.tabBar.isHidden || controller.tabBar.alpha > 0.01 {
          controller.setTabBarHidden(false, animated: false)
          controller.setTabBarHidden(true, animated: false)
        }
      }
      if !controller.tabBar.isHidden {
        controller.tabBar.isHidden = true
      }
      if controller.tabBar.alpha != 0 {
        controller.tabBar.alpha = 0
      }
      if controller.tabBar.isUserInteractionEnabled {
        controller.tabBar.isUserInteractionEnabled = false
      }
    }
    forcedHidden = true
  }

  private func releaseTabBarHidden() {
    enforceGeneration &+= 1
    tabBarHiddenObservation?.invalidate()
    tabBarHiddenObservation = nil
    tabBarAlphaObservation?.invalidate()
    tabBarAlphaObservation = nil
    guard forcedHidden, let controller = observedController else { return }
    isApplying = true
    defer { isApplying = false }
    UIView.performWithoutAnimation {
      if #available(iOS 18.0, *), controller.isTabBarHidden {
        controller.setTabBarHidden(false, animated: false)
      }
      controller.tabBar.isHidden = false
      controller.tabBar.alpha = 1
      controller.tabBar.isUserInteractionEnabled = true
    }
    forcedHidden = false
  }
}
