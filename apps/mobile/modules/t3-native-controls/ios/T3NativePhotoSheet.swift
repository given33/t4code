import AVFoundation
import Photos
import PhotosUI
import UIKit
import UniformTypeIdentifiers

struct T3NativePhotoSheetActionConfig {
  let id: String
  let title: String
  let symbolName: String
}

struct T3NativePhotoSheetStrings {
  let recentsTitle: String
  let closeLabel: String
  let addCountTemplate: String
  let limitedAccessBanner: String
  let manageAccessButton: String
  let permissionTitle: String
  let permissionMessage: String
  let openSystemPickerButton: String
  let openSettingsButton: String
  let emptyTitle: String

  init(from dict: [String: Any]) {
    self.recentsTitle = (dict["recentsTitle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Recents"
    self.closeLabel = (dict["closeLabel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Close"
    self.addCountTemplate = (dict["addCountTemplate"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Add %d"
    self.limitedAccessBanner = (dict["limitedAccessBanner"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Limited photo access"
    self.manageAccessButton = (dict["manageAccessButton"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Manage"
    self.permissionTitle = (dict["permissionTitle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Photo Library Access"
    self.permissionMessage = (dict["permissionMessage"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Allow photo access to browse recent photos here, or use the system photo picker."
    self.openSystemPickerButton = (dict["openSystemPickerButton"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Use System Picker"
    self.openSettingsButton = (dict["openSettingsButton"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "Open Settings"
    self.emptyTitle = (dict["emptyTitle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "No photos yet"
  }

  func formatAddCount(_ count: Int) -> String {
    if addCountTemplate.contains("%d") {
      return addCountTemplate.replacingOccurrences(of: "%d", with: "\(count)")
    }
    return "\(addCountTemplate) (\(count))"
  }
}

struct T3NativePhotoSheetOptions {
  let allowVideos: Bool
  let maxSelection: Int
  let appearance: String
  let secondaryActions: [T3NativePhotoSheetActionConfig]
  let strings: T3NativePhotoSheetStrings

  init(from dict: [String: Any]) {
    self.allowVideos = (dict["allowVideos"] as? Bool) ?? false
    self.maxSelection = max(1, (dict["maxSelection"] as? Int) ?? 10)
    self.appearance = (dict["appearance"] as? String) ?? "system"
    self.strings = T3NativePhotoSheetStrings(from: (dict["strings"] as? [String: Any]) ?? [:])
    let rawActions = (dict["secondaryActions"] as? [[String: Any]]) ?? []
    self.secondaryActions = rawActions.compactMap { entry in
      guard let id = entry["id"] as? String, !id.isEmpty else { return nil }
      let title = (entry["title"] as? String) ?? id
      let symbol: String
      switch id {
      case "files": symbol = "folder"
      case "camera": symbol = "camera"
      case "secret": symbol = "lock"
      default: symbol = (entry["symbol"] as? String) ?? "plus"
      }
      return T3NativePhotoSheetActionConfig(id: id, title: title, symbolName: symbol)
    }
  }
}

private extension String {
  var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// Telegram-inspired half-sheet photo picker with 2-tap instant attach, multi-select badges,
/// album dropdown, and compact top-right secondary actions (files, camera, add secret).
final class T3NativePhotoSheet: NSObject {
  private let completion: ([String: Any]) -> Void
  private weak var controller: T3NativePhotoSheetViewController?
  private var finished = false

  init(completion: @escaping ([String: Any]) -> Void) {
    self.completion = completion
    super.init()
  }

  func present(options: T3NativePhotoSheetOptions, from presenter: UIViewController) {
    let sheetController = T3NativePhotoSheetViewController(options: options) { [weak self] result in
      self?.finish(result)
    }
    sheetController.modalPresentationStyle = .pageSheet
    if options.appearance == "dark" {
      sheetController.overrideUserInterfaceStyle = .dark
    } else if options.appearance == "light" {
      sheetController.overrideUserInterfaceStyle = .light
    }
    sheetController.preferredContentSize = CGSize(width: 540, height: 640)

    if let sheet = sheetController.sheetPresentationController {
      let halfDetentId = UISheetPresentationController.Detent.Identifier("t3-photo-sheet-half")
      let halfDetent = UISheetPresentationController.Detent.custom(identifier: halfDetentId) { context in
        min(max(context.maximumDetentValue * 0.62, 420), min(context.maximumDetentValue * 0.85, 620))
      }
      sheet.detents = [halfDetent, .large()]
      sheet.selectedDetentIdentifier = halfDetentId
      sheet.prefersGrabberVisible = true
      sheet.prefersScrollingExpandsWhenScrolledToEdge = true
      sheet.prefersEdgeAttachedInCompactHeight = true
      sheet.preferredCornerRadius = 32
    }

    sheetController.presentationController?.delegate = sheetController
    self.controller = sheetController
    presenter.present(sheetController, animated: true)
  }

  func dismiss() {
    guard !finished else { return }
    guard let controller else {
      finish(["kind": "cancel"])
      return
    }
    controller.dismissFromExternal()
  }

  private func finish(_ result: [String: Any]) {
    guard !finished else { return }
    finished = true
    controller = nil
    completion(result)
  }
}

private struct T3PhotoAlbumEntry {
  let id: String
  let title: String
  let collection: PHAssetCollection
  let count: Int
}

private final class T3NativePhotoSheetViewController: UIViewController,
  UICollectionViewDataSource,
  UICollectionViewDelegate,
  UICollectionViewDataSourcePrefetching,
  PHPhotoLibraryChangeObserver,
  UIAdaptivePresentationControllerDelegate
{
  private let options: T3NativePhotoSheetOptions
  private let onFinish: ([String: Any]) -> Void

  private let imageManager = PHCachingImageManager()
  private var fetchResult: PHFetchResult<PHAsset>?
  private var albums: [T3PhotoAlbumEntry] = []
  private var activeAlbumId: String = "recents"
  private var observingPhotoLibrary = false

  private var selectedAssetIds: [String] = []
  private var selectedAssetsById: [String: PHAsset] = [:]
  private var isExporting = false
  private var exportingSingleAssetId: String?
  private var activeExportTask: Task<Void, Never>?
  private var activeImageRequestIds: [PHImageRequestID] = []
  private var completed = false

  private var cachedThumbnailSize = CGSize(width: 240, height: 240)
  private var lastLayoutWidth: CGFloat = 0

  private let selectionFeedback = UIImpactFeedbackGenerator(style: .light)
  private let warningFeedback = UINotificationFeedbackGenerator()

  // Header views
  private let headerContainer = UIView()
  private let closeButton = UIButton(type: .system)
  private let albumButton = UIButton(type: .system)
  private let actionsCapsuleContainer = UIView()
  private var actionsEffectView: UIVisualEffectView?
  private let actionsStack = UIStackView()

  // Limited access banner
  private let limitedBanner = UIView()
  private var limitedBannerHeightConstraint: NSLayoutConstraint!

  // Collection view
  private let flowLayout = UICollectionViewFlowLayout()
  private lazy var collectionView = UICollectionView(frame: .zero, collectionViewLayout: flowLayout)

  // Empty / permission state
  private let stateContainer = UIView()
  private let stateIconView = UIImageView()
  private let stateTitleLabel = UILabel()
  private let stateMessageLabel = UILabel()
  private let statePrimaryButton = UIButton(type: .system)
  private let stateSecondaryButton = UIButton(type: .system)

  // Floating multi-select confirm pill
  private let confirmButton = UIButton(type: .system)
  private let confirmSpinner = UIActivityIndicatorView(style: .medium)
  private var confirmBottomConstraint: NSLayoutConstraint!

  init(options: T3NativePhotoSheetOptions, onFinish: @escaping ([String: Any]) -> Void) {
    self.options = options
    self.onFinish = onFinish
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  deinit {
    if observingPhotoLibrary {
      PHPhotoLibrary.shared().unregisterChangeObserver(self)
    }
    cancelPendingExports()
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    selectionFeedback.prepare()
    configureHeader()
    configureLimitedBanner()
    configureCollectionView()
    configureStateView()
    configureConfirmButton()
    requestOrLoadPhotos()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    updateGridLayoutIfNeeded()
    updateCollectionBottomInset()
  }

  func dismissFromExternal() {
    cancelPendingExports()
    if presentingViewController != nil {
      dismiss(animated: false) { [weak self] in
        self?.deliverOnce(["kind": "cancel"])
      }
    } else {
      deliverOnce(["kind": "cancel"])
    }
  }

  // MARK: - UI Setup

  private func configureHeader() {
    headerContainer.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(headerContainer)

    // Close button (top-left glass circle)
    closeButton.translatesAutoresizingMaskIntoConstraints = false
    if #available(iOS 26.0, *) {
      var config = UIButton.Configuration.glass()
      config.image = UIImage(
        systemName: "xmark",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
      )
      config.cornerStyle = .capsule
      config.baseForegroundColor = .label
      closeButton.configuration = config
    } else {
      var config = UIButton.Configuration.filled()
      config.image = UIImage(
        systemName: "xmark",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
      )
      config.cornerStyle = .capsule
      config.baseBackgroundColor = .secondarySystemFill
      config.baseForegroundColor = .label
      closeButton.configuration = config
    }
    closeButton.accessibilityLabel = options.strings.closeLabel
    closeButton.addTarget(self, action: #selector(handleCloseTap), for: .touchUpInside)
    headerContainer.addSubview(closeButton)

    // Right secondary actions capsule (files, camera, secret)
    actionsCapsuleContainer.translatesAutoresizingMaskIntoConstraints = false
    headerContainer.addSubview(actionsCapsuleContainer)

    let hasSecondary = !options.secondaryActions.isEmpty
    actionsCapsuleContainer.isHidden = !hasSecondary
    if hasSecondary {
      let effect: UIVisualEffect
      if #available(iOS 26.0, *) {
        let glass = UIGlassEffect(style: .regular)
        glass.isInteractive = true
        effect = glass
      } else {
        effect = UIBlurEffect(style: .systemThinMaterial)
      }
      let effectView = UIVisualEffectView(effect: effect)
      effectView.translatesAutoresizingMaskIntoConstraints = false
      effectView.layer.cornerRadius = 19
      effectView.layer.cornerCurve = .continuous
      effectView.clipsToBounds = true
      if #unavailable(iOS 26.0) {
        effectView.layer.borderWidth = 0.5
        effectView.layer.borderColor = UIColor.separator.withAlphaComponent(0.4).cgColor
      }
      actionsCapsuleContainer.addSubview(effectView)
      actionsEffectView = effectView

      actionsStack.translatesAutoresizingMaskIntoConstraints = false
      actionsStack.axis = .horizontal
      actionsStack.alignment = .center
      actionsStack.distribution = .fillEqually
      actionsStack.spacing = 0
      effectView.contentView.addSubview(actionsStack)

      let horizontalInset: CGFloat = options.secondaryActions.count > 1 ? 4 : 0
      NSLayoutConstraint.activate([
        effectView.leadingAnchor.constraint(equalTo: actionsCapsuleContainer.leadingAnchor),
        effectView.trailingAnchor.constraint(equalTo: actionsCapsuleContainer.trailingAnchor),
        effectView.topAnchor.constraint(equalTo: actionsCapsuleContainer.topAnchor),
        effectView.bottomAnchor.constraint(equalTo: actionsCapsuleContainer.bottomAnchor),
        actionsStack.leadingAnchor.constraint(equalTo: effectView.contentView.leadingAnchor, constant: horizontalInset),
        actionsStack.trailingAnchor.constraint(equalTo: effectView.contentView.trailingAnchor, constant: -horizontalInset),
        actionsStack.topAnchor.constraint(equalTo: effectView.contentView.topAnchor),
        actionsStack.bottomAnchor.constraint(equalTo: effectView.contentView.bottomAnchor),
      ])

      for (index, action) in options.secondaryActions.enumerated() {
        let btn = UIButton(type: .system)
        btn.translatesAutoresizingMaskIntoConstraints = false
        btn.tag = index
        let icon = UIImage(
          systemName: action.symbolName,
          withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .medium)
        )
        btn.setImage(icon, for: .normal)
        btn.tintColor = .label
        btn.accessibilityLabel = action.title
        btn.addTarget(self, action: #selector(handleSecondaryActionTap(_:)), for: .touchUpInside)
        NSLayoutConstraint.activate([
          btn.widthAnchor.constraint(equalToConstant: 38),
          btn.heightAnchor.constraint(equalToConstant: 38),
        ])
        actionsStack.addArrangedSubview(btn)
      }
    }

    // Center album dropdown title button
    albumButton.translatesAutoresizingMaskIntoConstraints = false
    var albumConfig = UIButton.Configuration.plain()
    albumConfig.baseForegroundColor = .label
    albumConfig.imagePlacement = .trailing
    albumConfig.imagePadding = 5
    albumConfig.contentInsets = NSDirectionalEdgeInsets(top: 6, leading: 8, bottom: 6, trailing: 8)
    albumConfig.titleLineBreakMode = .byTruncatingTail
    albumButton.configuration = albumConfig
    albumButton.showsMenuAsPrimaryAction = true
    albumButton.isEnabled = false
    updateAlbumButtonTitle(options.strings.recentsTitle, hasMenu: false)
    headerContainer.addSubview(albumButton)

    let centerX = albumButton.centerXAnchor.constraint(equalTo: headerContainer.centerXAnchor)
    centerX.priority = .defaultLow
    let trailingLimit: NSLayoutAnchor<NSLayoutXAxisAnchor> = hasSecondary
      ? actionsCapsuleContainer.leadingAnchor
      : headerContainer.trailingAnchor

    NSLayoutConstraint.activate([
      headerContainer.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 12),
      headerContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      headerContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      headerContainer.heightAnchor.constraint(equalToConstant: 52),

      closeButton.leadingAnchor.constraint(equalTo: headerContainer.leadingAnchor, constant: 16),
      closeButton.centerYAnchor.constraint(equalTo: headerContainer.centerYAnchor),
      closeButton.widthAnchor.constraint(equalToConstant: 38),
      closeButton.heightAnchor.constraint(equalToConstant: 38),

      actionsCapsuleContainer.trailingAnchor.constraint(equalTo: headerContainer.trailingAnchor, constant: -16),
      actionsCapsuleContainer.centerYAnchor.constraint(equalTo: headerContainer.centerYAnchor),
      actionsCapsuleContainer.heightAnchor.constraint(equalToConstant: 38),

      centerX,
      albumButton.centerYAnchor.constraint(equalTo: headerContainer.centerYAnchor),
      albumButton.leadingAnchor.constraint(greaterThanOrEqualTo: closeButton.trailingAnchor, constant: 8),
      albumButton.trailingAnchor.constraint(lessThanOrEqualTo: trailingLimit, constant: hasSecondary ? -8 : -16),
    ])
  }

  private func updateAlbumButtonTitle(_ title: String, hasMenu: Bool) {
    var config = albumButton.configuration ?? UIButton.Configuration.plain()
    var attr = AttributedString(title)
    attr.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
    config.attributedTitle = attr
    if hasMenu {
      config.image = UIImage(
        systemName: "chevron.down",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 11, weight: .bold)
      )?.withTintColor(.secondaryLabel, renderingMode: .alwaysOriginal)
    } else {
      config.image = nil
    }
    albumButton.configuration = config
    albumButton.isEnabled = hasMenu
  }

  private func configureLimitedBanner() {
    limitedBanner.translatesAutoresizingMaskIntoConstraints = false
    limitedBanner.backgroundColor = .secondarySystemBackground
    limitedBanner.clipsToBounds = true
    limitedBanner.isHidden = true
    view.addSubview(limitedBanner)

    let label = UILabel()
    label.translatesAutoresizingMaskIntoConstraints = false
    label.text = options.strings.limitedAccessBanner
    label.font = UIFont.systemFont(ofSize: 13)
    label.textColor = .secondaryLabel
    label.lineBreakMode = .byTruncatingTail
    limitedBanner.addSubview(label)

    let manageButton = UIButton(type: .system)
    manageButton.translatesAutoresizingMaskIntoConstraints = false
    manageButton.setTitle(options.strings.manageAccessButton, for: .normal)
    manageButton.titleLabel?.font = UIFont.systemFont(ofSize: 13, weight: .semibold)
    manageButton.addTarget(self, action: #selector(handleManageLimitedTap), for: .touchUpInside)
    manageButton.setContentCompressionResistancePriority(.required, for: .horizontal)
    limitedBanner.addSubview(manageButton)

    limitedBannerHeightConstraint = limitedBanner.heightAnchor.constraint(equalToConstant: 0)
    NSLayoutConstraint.activate([
      limitedBanner.topAnchor.constraint(equalTo: headerContainer.bottomAnchor, constant: 4),
      limitedBanner.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      limitedBanner.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      limitedBannerHeightConstraint,

      label.leadingAnchor.constraint(equalTo: limitedBanner.leadingAnchor, constant: 16),
      label.centerYAnchor.constraint(equalTo: limitedBanner.centerYAnchor),
      label.trailingAnchor.constraint(lessThanOrEqualTo: manageButton.leadingAnchor, constant: -12),

      manageButton.trailingAnchor.constraint(equalTo: limitedBanner.trailingAnchor, constant: -16),
      manageButton.centerYAnchor.constraint(equalTo: limitedBanner.centerYAnchor),
    ])
  }

  private func setLimitedBannerVisible(_ visible: Bool) {
    limitedBanner.isHidden = !visible
    limitedBannerHeightConstraint.constant = visible ? 36 : 0
  }

  private func configureCollectionView() {
    flowLayout.minimumInteritemSpacing = 1.5
    flowLayout.minimumLineSpacing = 1.5
    flowLayout.sectionInset = .zero

    collectionView.translatesAutoresizingMaskIntoConstraints = false
    collectionView.backgroundColor = .systemBackground
    collectionView.alwaysBounceVertical = true
    collectionView.dataSource = self
    collectionView.delegate = self
    collectionView.prefetchDataSource = self
    collectionView.register(T3PhotoGridCell.self, forCellWithReuseIdentifier: T3PhotoGridCell.reuseIdentifier)
    view.addSubview(collectionView)

    NSLayoutConstraint.activate([
      collectionView.topAnchor.constraint(equalTo: limitedBanner.bottomAnchor, constant: 2),
      collectionView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      collectionView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      collectionView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
  }

  private func configureStateView() {
    stateContainer.translatesAutoresizingMaskIntoConstraints = false
    stateContainer.isHidden = true
    view.addSubview(stateContainer)

    let stack = UIStackView()
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.axis = .vertical
    stack.alignment = .center
    stack.spacing = 12
    stateContainer.addSubview(stack)

    stateIconView.tintColor = .secondaryLabel
    stateIconView.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 38, weight: .regular)
    stateIconView.image = UIImage(systemName: "photo.on.rectangle.angled")
    stack.addArrangedSubview(stateIconView)

    stateTitleLabel.font = UIFont.systemFont(ofSize: 17, weight: .semibold)
    stateTitleLabel.textColor = .label
    stateTitleLabel.textAlignment = .center
    stateTitleLabel.numberOfLines = 0
    stack.addArrangedSubview(stateTitleLabel)

    stateMessageLabel.font = UIFont.systemFont(ofSize: 14)
    stateMessageLabel.textColor = .secondaryLabel
    stateMessageLabel.textAlignment = .center
    stateMessageLabel.numberOfLines = 0
    stack.addArrangedSubview(stateMessageLabel)

    var primaryConfig = UIButton.Configuration.filled()
    primaryConfig.cornerStyle = .capsule
    primaryConfig.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 20, bottom: 10, trailing: 20)
    statePrimaryButton.configuration = primaryConfig
    statePrimaryButton.addTarget(self, action: #selector(handleOpenSystemPickerTap), for: .touchUpInside)
    stack.addArrangedSubview(statePrimaryButton)
    stack.setCustomSpacing(18, after: stateMessageLabel)

    let secondaryConfig = UIButton.Configuration.plain()
    stateSecondaryButton.configuration = secondaryConfig
    stateSecondaryButton.addTarget(self, action: #selector(handleOpenSettingsTap), for: .touchUpInside)
    stack.addArrangedSubview(stateSecondaryButton)

    NSLayoutConstraint.activate([
      stateContainer.topAnchor.constraint(equalTo: limitedBanner.bottomAnchor),
      stateContainer.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      stateContainer.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      stateContainer.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),

      stack.centerYAnchor.constraint(equalTo: stateContainer.centerYAnchor, constant: -16),
      stack.leadingAnchor.constraint(equalTo: stateContainer.leadingAnchor, constant: 32),
      stack.trailingAnchor.constraint(equalTo: stateContainer.trailingAnchor, constant: -32),
    ])
  }

  private func configureConfirmButton() {
    confirmButton.translatesAutoresizingMaskIntoConstraints = false
    var config = UIButton.Configuration.filled()
    config.cornerStyle = .capsule
    config.baseBackgroundColor = .systemBlue
    config.baseForegroundColor = .white
    config.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 24, bottom: 12, trailing: 24)
    config.imagePlacement = .leading
    config.imagePadding = 8
    confirmButton.configuration = config
    confirmButton.layer.shadowColor = UIColor.black.cgColor
    confirmButton.layer.shadowOpacity = 0.22
    confirmButton.layer.shadowRadius = 12
    confirmButton.layer.shadowOffset = CGSize(width: 0, height: 4)
    confirmButton.alpha = 0
    confirmButton.transform = CGAffineTransform(translationX: 0, y: 24).scaledBy(x: 0.94, y: 0.94)
    confirmButton.isUserInteractionEnabled = false
    confirmButton.addTarget(self, action: #selector(handleConfirmSelectionTap), for: .touchUpInside)
    view.addSubview(confirmButton)

    confirmSpinner.translatesAutoresizingMaskIntoConstraints = false
    confirmSpinner.color = .white
    confirmSpinner.hidesWhenStopped = true
    confirmButton.addSubview(confirmSpinner)

    confirmBottomConstraint = confirmButton.bottomAnchor.constraint(
      equalTo: view.safeAreaLayoutGuide.bottomAnchor,
      constant: -12
    )
    NSLayoutConstraint.activate([
      confirmButton.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      confirmButton.heightAnchor.constraint(equalToConstant: 48),
      confirmBottomConstraint,

      confirmSpinner.centerXAnchor.constraint(equalTo: confirmButton.centerXAnchor),
      confirmSpinner.centerYAnchor.constraint(equalTo: confirmButton.centerYAnchor),
    ])
  }

  private func updateGridLayoutIfNeeded() {
    let width = collectionView.bounds.width
    guard width > 0, abs(width - lastLayoutWidth) > 0.5 else { return }
    lastLayoutWidth = width
    let columns: CGFloat = width >= 500 ? 4 : 3
    let spacing = flowLayout.minimumInteritemSpacing
    let side = floor((width - spacing * (columns - 1)) / columns)
    flowLayout.itemSize = CGSize(width: side, height: side)
    let scale = min(UIScreen.main.scale, 3.0)
    cachedThumbnailSize = CGSize(width: side * scale, height: side * scale)
  }

  private func updateCollectionBottomInset() {
    let extra: CGFloat = selectedAssetIds.isEmpty ? 16 : 80
    let targetBottom = extra
    if abs(collectionView.contentInset.bottom - targetBottom) > 0.5 {
      collectionView.contentInset.bottom = targetBottom
      collectionView.verticalScrollIndicatorInsets.bottom = targetBottom
    }
  }

  // MARK: - Photos Loading & Permissions

  private func requestOrLoadPhotos() {
    let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    switch status {
    case .authorized, .limited:
      handleAuthorized(limited: status == .limited)
    case .notDetermined:
      PHPhotoLibrary.requestAuthorization(for: .readWrite) { [weak self] nextStatus in
        DispatchQueue.main.async {
          guard let self, !self.completed else { return }
          if nextStatus == .authorized || nextStatus == .limited {
            self.handleAuthorized(limited: nextStatus == .limited)
          } else {
            self.showPermissionDeniedState()
          }
        }
      }
    case .denied, .restricted:
      showPermissionDeniedState()
    @unknown default:
      showPermissionDeniedState()
    }
  }

  private func handleAuthorized(limited: Bool) {
    if !observingPhotoLibrary {
      PHPhotoLibrary.shared().register(self)
      observingPhotoLibrary = true
    }
    setLimitedBannerVisible(limited)
    stateContainer.isHidden = true
    collectionView.isHidden = false
    reloadAlbumsAndAssets()
  }

  private func showPermissionDeniedState() {
    setLimitedBannerVisible(false)
    collectionView.isHidden = true
    stateContainer.isHidden = false
    stateIconView.image = UIImage(systemName: "photo.on.rectangle.angled")
    stateTitleLabel.text = options.strings.permissionTitle
    stateMessageLabel.text = options.strings.permissionMessage
    stateMessageLabel.isHidden = false
    statePrimaryButton.configuration?.title = options.strings.openSystemPickerButton
    statePrimaryButton.isHidden = false
    stateSecondaryButton.configuration?.title = options.strings.openSettingsButton
    stateSecondaryButton.isHidden = false
    updateAlbumButtonTitle(options.strings.recentsTitle, hasMenu: false)
  }

  private func showEmptyLibraryState() {
    stateContainer.isHidden = false
    stateIconView.image = UIImage(systemName: "photo")
    stateTitleLabel.text = options.strings.emptyTitle
    stateMessageLabel.isHidden = true
    statePrimaryButton.isHidden = true
    stateSecondaryButton.isHidden = true
  }

  private func assetFetchOptions() -> PHFetchOptions {
    let fetchOptions = PHFetchOptions()
    fetchOptions.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
    if options.allowVideos {
      fetchOptions.predicate = NSPredicate(
        format: "mediaType == %d || mediaType == %d",
        PHAssetMediaType.image.rawValue,
        PHAssetMediaType.video.rawValue
      )
    } else {
      fetchOptions.predicate = NSPredicate(format: "mediaType == %d", PHAssetMediaType.image.rawValue)
    }
    return fetchOptions
  }

  private func reloadAlbumsAndAssets() {
    let allowVideos = options.allowVideos
    let recentsLabel = options.strings.recentsTitle
    let fetchOptions = assetFetchOptions()

    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      guard let self else { return }
      var entries: [T3PhotoAlbumEntry] = []

      let smartSubtypes: [(String, PHAssetCollectionSubtype, String?)] = [
        ("recents", .smartAlbumUserLibrary, recentsLabel),
        ("favorites", .smartAlbumFavorites, nil),
        ("screenshots", .smartAlbumScreenshots, nil),
        ("selfies", .smartAlbumSelfPortraits, nil),
      ] + (allowVideos ? [("videos", .smartAlbumVideos, nil)] : [])

      for (id, subtype, overrideTitle) in smartSubtypes {
        let collections = PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: subtype, options: nil)
        if let collection = collections.firstObject {
          let count = PHAsset.fetchAssets(in: collection, options: fetchOptions).count
          if id == "recents" || count > 0 {
            entries.append(
              T3PhotoAlbumEntry(
                id: id,
                title: overrideTitle ?? (collection.localizedTitle ?? recentsLabel),
                collection: collection,
                count: count
              )
            )
          }
        }
      }

      let userAlbums = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil)
      userAlbums.enumerateObjects { collection, _, _ in
        let count = PHAsset.fetchAssets(in: collection, options: fetchOptions).count
        if count > 0 {
          entries.append(
            T3PhotoAlbumEntry(
              id: collection.localIdentifier,
              title: collection.localizedTitle ?? "Album",
              collection: collection,
              count: count
            )
          )
        }
      }

      let chosen = entries.first(where: { $0.id == self.activeAlbumId }) ?? entries.first
      let result: PHFetchResult<PHAsset>
      if let chosen {
        result = PHAsset.fetchAssets(in: chosen.collection, options: fetchOptions)
      } else {
        result = PHAsset.fetchAssets(with: fetchOptions)
      }

      DispatchQueue.main.async {
        guard !self.completed else { return }
        self.albums = entries
        if let chosen {
          self.activeAlbumId = chosen.id
        }
        self.imageManager.stopCachingImagesForAllAssets()
        self.fetchResult = result
        self.rebuildAlbumMenu()
        self.collectionView.reloadData()
        if result.count == 0 {
          self.showEmptyLibraryState()
        } else {
          self.stateContainer.isHidden = true
        }
      }
    }
  }

  private func rebuildAlbumMenu() {
    let activeTitle = albums.first(where: { $0.id == activeAlbumId })?.title ?? options.strings.recentsTitle
    guard albums.count > 1 else {
      albumButton.menu = nil
      updateAlbumButtonTitle(activeTitle, hasMenu: false)
      return
    }
    let actions = albums.map { album in
      UIAction(
        title: album.title,
        subtitle: "\(album.count)",
        state: album.id == activeAlbumId ? .on : .off
      ) { [weak self] _ in
        self?.selectAlbum(album)
      }
    }
    albumButton.menu = UIMenu(children: actions)
    updateAlbumButtonTitle(activeTitle, hasMenu: true)
  }

  private func selectAlbum(_ album: T3PhotoAlbumEntry) {
    guard album.id != activeAlbumId else { return }
    activeAlbumId = album.id
    let result = PHAsset.fetchAssets(in: album.collection, options: assetFetchOptions())
    imageManager.stopCachingImagesForAllAssets()
    fetchResult = result
    rebuildAlbumMenu()
    collectionView.reloadData()
    if result.count > 0 {
      stateContainer.isHidden = true
      collectionView.setContentOffset(.zero, animated: false)
    } else {
      showEmptyLibraryState()
    }
  }

  func photoLibraryDidChange(_ changeInstance: PHChange) {
    DispatchQueue.main.async { [weak self] in
      guard let self, !self.completed else { return }
      self.reloadAlbumsAndAssets()
    }
  }

  // MARK: - Selection & Export

  private func selectionNumber(for assetId: String) -> Int? {
    selectedAssetIds.firstIndex(of: assetId).map { $0 + 1 }
  }

  private func toggleSelection(for asset: PHAsset) {
    guard !isExporting else { return }
    let id = asset.localIdentifier
    if let existingIndex = selectedAssetIds.firstIndex(of: id) {
      selectedAssetIds.remove(at: existingIndex)
      selectedAssetsById.removeValue(forKey: id)
      selectionFeedback.impactOccurred()
    } else {
      if selectedAssetIds.count >= options.maxSelection {
        warningFeedback.notificationOccurred(.warning)
        pulseConfirmButton()
        return
      }
      selectedAssetIds.append(id)
      selectedAssetsById[id] = asset
      selectionFeedback.impactOccurred()
    }
    refreshVisibleSelectionBadges(animatedAssetId: id)
    updateConfirmButton(animated: true)
  }

  private func refreshVisibleSelectionBadges(animatedAssetId: String?) {
    guard let fetchResult else { return }
    for cell in collectionView.visibleCells {
      guard let photoCell = cell as? T3PhotoGridCell,
        let indexPath = collectionView.indexPath(for: cell),
        indexPath.item < fetchResult.count
      else { continue }
      let asset = fetchResult.object(at: indexPath.item)
      let number = selectionNumber(for: asset.localIdentifier)
      photoCell.setSelectionNumber(number, animated: asset.localIdentifier == animatedAssetId)
      photoCell.setBusy(exportingSingleAssetId == asset.localIdentifier)
    }
  }

  private func updateConfirmButton(animated: Bool) {
    let count = selectedAssetIds.count
    let visible = count > 0
    if visible {
      var config = confirmButton.configuration ?? UIButton.Configuration.filled()
      var attr = AttributedString(options.strings.formatAddCount(count))
      attr.font = UIFont.systemFont(ofSize: 16, weight: .semibold)
      config.attributedTitle = attr
      config.image = UIImage(
        systemName: "arrow.up.circle.fill",
        withConfiguration: UIImage.SymbolConfiguration(pointSize: 17, weight: .semibold)
      )
      confirmButton.configuration = config
    }
    confirmButton.isUserInteractionEnabled = visible && !isExporting
    updateCollectionBottomInset()

    let apply = {
      self.confirmButton.alpha = visible ? 1 : 0
      self.confirmButton.transform = visible
        ? .identity
        : CGAffineTransform(translationX: 0, y: 24).scaledBy(x: 0.94, y: 0.94)
    }
    if animated {
      UIView.animate(
        withDuration: 0.28,
        delay: 0,
        usingSpringWithDamping: 0.82,
        initialSpringVelocity: 0.4,
        options: [.allowUserInteraction, .beginFromCurrentState],
        animations: apply
      )
    } else {
      apply()
    }
  }

  private func pulseConfirmButton() {
    UIView.animate(withDuration: 0.08, animations: {
      self.confirmButton.transform = CGAffineTransform(scaleX: 1.05, y: 1.05)
    }, completion: { _ in
      UIView.animate(withDuration: 0.14) {
        self.confirmButton.transform = .identity
      }
    })
  }

  private func beginExport(assets: [PHAsset], singleAssetId: String?) {
    guard !isExporting, !assets.isEmpty else { return }
    isExporting = true
    exportingSingleAssetId = singleAssetId
    confirmButton.isUserInteractionEnabled = false
    if singleAssetId != nil {
      refreshVisibleSelectionBadges(animatedAssetId: nil)
    } else {
      var config = confirmButton.configuration ?? UIButton.Configuration.filled()
      config.attributedTitle = AttributedString("")
      config.image = nil
      confirmButton.configuration = config
      confirmSpinner.startAnimating()
    }

    activeExportTask = Task { [weak self] in
      guard let self else { return }
      var exported: [[String: Any]] = []
      for asset in assets {
        if Task.isCancelled { break }
        if let item = await self.exportSingleAsset(asset) {
          exported.append(item)
        }
      }
      await MainActor.run {
        guard !self.completed else {
          Self.cleanupExportedFiles(exported)
          return
        }
        if Task.isCancelled {
          Self.cleanupExportedFiles(exported)
          self.resetExportUI()
          return
        }
        if exported.isEmpty {
          self.resetExportUI()
          self.warningFeedback.notificationOccurred(.error)
          return
        }
        self.dismissAndDeliver(["kind": "assets", "assets": exported])
      }
    }
  }

  private func resetExportUI() {
    isExporting = false
    exportingSingleAssetId = nil
    confirmSpinner.stopAnimating()
    refreshVisibleSelectionBadges(animatedAssetId: nil)
    updateConfirmButton(animated: false)
  }

  private func cancelPendingExports() {
    activeExportTask?.cancel()
    activeExportTask = nil
    for requestId in activeImageRequestIds {
      PHImageManager.default().cancelImageRequest(requestId)
    }
    activeImageRequestIds.removeAll()
  }

  private static func cleanupExportedFiles(_ items: [[String: Any]]) {
    for item in items {
      if let uri = item["uri"] as? String, let url = URL(string: uri), url.isFileURL {
        try? FileManager.default.removeItem(at: url)
      }
    }
  }

  private func exportSingleAsset(_ asset: PHAsset) async -> [String: Any]? {
    if asset.mediaType == .video {
      return await exportVideoAsset(asset)
    }
    return await exportImageAsset(asset)
  }

  private func exportImageAsset(_ asset: PHAsset) async -> [String: Any]? {
    await withCheckedContinuation { continuation in
      let options = PHImageRequestOptions()
      options.isNetworkAccessAllowed = true
      options.deliveryMode = .highQualityFormat
      options.version = .current

      var resumed = false
      let requestId = PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) {
        data, dataUTI, _, _ in
        guard !resumed else { return }
        resumed = true
        guard let data, !data.isEmpty else {
          continuation.resume(returning: nil)
          return
        }
        let utType = dataUTI.flatMap { UTType($0) }
        let mimeType = utType?.preferredMIMEType ?? "image/jpeg"
        let ext = utType?.preferredFilenameExtension ?? "jpg"
        let baseName = Self.preferredFileName(for: asset, fallbackExt: ext)
        let tempURL = FileManager.default.temporaryDirectory
          .appendingPathComponent("t3-photo-\(UUID().uuidString).\(ext)")
        do {
          try data.write(to: tempURL, options: .atomic)
          continuation.resume(returning: [
            "uri": tempURL.absoluteString,
            "fileName": baseName,
            "mimeType": mimeType,
            "type": "image",
            "width": asset.pixelWidth,
            "height": asset.pixelHeight,
            "fileSize": data.count,
          ])
        } catch {
          try? FileManager.default.removeItem(at: tempURL)
          continuation.resume(returning: nil)
        }
      }
      DispatchQueue.main.async { [weak self] in
        self?.activeImageRequestIds.append(requestId)
      }
    }
  }

  private func exportVideoAsset(_ asset: PHAsset) async -> [String: Any]? {
    await withCheckedContinuation { continuation in
      let options = PHVideoRequestOptions()
      options.isNetworkAccessAllowed = true
      options.deliveryMode = .highQualityFormat
      options.version = .current

      var resumed = false
      let requestId = PHImageManager.default().requestAVAsset(forVideo: asset, options: options) {
        avAsset, _, _ in
        guard !resumed else { return }
        resumed = true
        if let urlAsset = avAsset as? AVURLAsset {
          let sourceURL = urlAsset.url
          let ext = sourceURL.pathExtension.isEmpty ? "mov" : sourceURL.pathExtension.lowercased()
          let mimeType = UTType(filenameExtension: ext)?.preferredMIMEType ?? "video/quicktime"
          let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("t3-video-\(UUID().uuidString).\(ext)")
          do {
            try FileManager.default.copyItem(at: sourceURL, to: tempURL)
            let attrs = try? FileManager.default.attributesOfItem(atPath: tempURL.path)
            let fileSize = (attrs?[.size] as? NSNumber)?.intValue ?? 0
            continuation.resume(returning: [
              "uri": tempURL.absoluteString,
              "fileName": Self.preferredFileName(for: asset, fallbackExt: ext),
              "mimeType": mimeType,
              "type": "video",
              "width": asset.pixelWidth,
              "height": asset.pixelHeight,
              "fileSize": fileSize,
            ])
            return
          } catch {
            try? FileManager.default.removeItem(at: tempURL)
          }
        }
        guard let avAsset,
          let session = AVAssetExportSession(asset: avAsset, presetName: AVAssetExportPresetPassthrough)
            ?? AVAssetExportSession(asset: avAsset, presetName: AVAssetExportPresetMediumQuality)
        else {
          continuation.resume(returning: nil)
          return
        }
        let tempURL = FileManager.default.temporaryDirectory
          .appendingPathComponent("t3-video-\(UUID().uuidString).mp4")
        Task {
          do {
            try await session.export(to: tempURL, as: .mp4)
            let attrs = try? FileManager.default.attributesOfItem(atPath: tempURL.path)
            let fileSize = (attrs?[.size] as? NSNumber)?.intValue ?? 0
            continuation.resume(returning: [
              "uri": tempURL.absoluteString,
              "fileName": Self.preferredFileName(for: asset, fallbackExt: "mp4"),
              "mimeType": "video/mp4",
              "type": "video",
              "width": asset.pixelWidth,
              "height": asset.pixelHeight,
              "fileSize": fileSize,
            ])
          } catch {
            try? FileManager.default.removeItem(at: tempURL)
            continuation.resume(returning: nil)
          }
        }
      }
      DispatchQueue.main.async { [weak self] in
        self?.activeImageRequestIds.append(requestId)
      }
    }
  }

  private static func preferredFileName(for asset: PHAsset, fallbackExt: String) -> String {
    let resources = PHAssetResource.assetResources(for: asset)
    if let primary = resources.first(where: { $0.type == .photo || $0.type == .video }) ?? resources.first,
      !primary.originalFilename.isEmpty
    {
      let base = (primary.originalFilename as NSString).deletingPathExtension
      return base.isEmpty ? "photo.\(fallbackExt)" : "\(base).\(fallbackExt)"
    }
    return "photo.\(fallbackExt)"
  }

  // MARK: - Actions & Dismissal

  @objc private func handleCloseTap() {
    cancelPendingExports()
    dismissAndDeliver(["kind": "cancel"])
  }

  @objc private func handleSecondaryActionTap(_ sender: UIButton) {
    guard options.secondaryActions.indices.contains(sender.tag) else { return }
    let action = options.secondaryActions[sender.tag]
    cancelPendingExports()
    dismissAndDeliver(["kind": "action", "action": action.id])
  }

  @objc private func handleConfirmSelectionTap() {
    let assets = selectedAssetIds.compactMap { selectedAssetsById[$0] }
    beginExport(assets: assets, singleAssetId: nil)
  }

  @objc private func handleManageLimitedTap() {
    PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: self)
  }

  @objc private func handleOpenSystemPickerTap() {
    cancelPendingExports()
    dismissAndDeliver(["kind": "system-library"])
  }

  @objc private func handleOpenSettingsTap() {
    guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
    UIApplication.shared.open(url)
  }

  private func dismissAndDeliver(_ result: [String: Any]) {
    guard !completed else { return }
    dismiss(animated: true) { [weak self] in
      self?.deliverOnce(result)
    }
  }

  private func deliverOnce(_ result: [String: Any]) {
    guard !completed else { return }
    completed = true
    onFinish(result)
  }

  func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
    cancelPendingExports()
    deliverOnce(["kind": "cancel"])
  }

  // MARK: - UICollectionViewDataSource & Delegate

  func collectionView(_ collectionView: UICollectionView, numberOfItemsInSection section: Int) -> Int {
    fetchResult?.count ?? 0
  }

  func collectionView(_ collectionView: UICollectionView, cellForItemAt indexPath: IndexPath) -> UICollectionViewCell {
    guard let cell = collectionView.dequeueReusableCell(
      withReuseIdentifier: T3PhotoGridCell.reuseIdentifier,
      for: indexPath
    ) as? T3PhotoGridCell,
      let fetchResult,
      indexPath.item < fetchResult.count
    else {
      return UICollectionViewCell()
    }
    let asset = fetchResult.object(at: indexPath.item)
    let id = asset.localIdentifier
    cell.configure(
      assetIdentifier: id,
      duration: asset.mediaType == .video ? asset.duration : nil,
      selectionNumber: selectionNumber(for: id),
      busy: exportingSingleAssetId == id,
      onToggleBadge: { [weak self] in
        self?.toggleSelection(for: asset)
      }
    )

    let requestOptions = PHImageRequestOptions()
    requestOptions.deliveryMode = .opportunistic
    requestOptions.resizeMode = .fast
    requestOptions.isNetworkAccessAllowed = true
    let requestId = imageManager.requestImage(
      for: asset,
      targetSize: cachedThumbnailSize,
      contentMode: .aspectFill,
      options: requestOptions
    ) { image, _ in
      if cell.representedAssetIdentifier == id, let image {
        cell.setThumbnail(image)
      }
    }
    cell.imageRequestId = requestId
    return cell
  }

  func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
    guard !isExporting, let fetchResult, indexPath.item < fetchResult.count else { return }
    let asset = fetchResult.object(at: indexPath.item)
    if selectedAssetIds.isEmpty {
      // 2-tap instant attach when nothing is in multi-select mode.
      selectionFeedback.impactOccurred()
      beginExport(assets: [asset], singleAssetId: asset.localIdentifier)
    } else {
      toggleSelection(for: asset)
    }
  }

  func collectionView(_ collectionView: UICollectionView, prefetchItemsAt indexPaths: [IndexPath]) {
    guard let fetchResult else { return }
    let assets = indexPaths.compactMap { $0.item < fetchResult.count ? fetchResult.object(at: $0.item) : nil }
    guard !assets.isEmpty else { return }
    imageManager.startCachingImages(for: assets, targetSize: cachedThumbnailSize, contentMode: .aspectFill, options: nil)
  }

  func collectionView(_ collectionView: UICollectionView, cancelPrefetchingForItemsAt indexPaths: [IndexPath]) {
    guard let fetchResult else { return }
    let assets = indexPaths.compactMap { $0.item < fetchResult.count ? fetchResult.object(at: $0.item) : nil }
    guard !assets.isEmpty else { return }
    imageManager.stopCachingImages(for: assets, targetSize: cachedThumbnailSize, contentMode: .aspectFill, options: nil)
  }
}

private final class T3PhotoGridCell: UICollectionViewCell {
  static let reuseIdentifier = "T3PhotoGridCell"

  var representedAssetIdentifier: String?
  var imageRequestId: PHImageRequestID = PHInvalidImageRequestID
  private var onToggleBadge: (() -> Void)?

  private let imageView = UIImageView()
  private let selectionBorderView = UIView()
  private let badgeButton = UIButton(type: .custom)
  private let badgeCircle = UIView()
  private let badgeLabel = UILabel()
  private let durationBadge = UIView()
  private let durationLabel = UILabel()
  private let busyScrim = UIView()
  private let busySpinner = UIActivityIndicatorView(style: .medium)

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.backgroundColor = .secondarySystemFill
    contentView.clipsToBounds = true

    imageView.translatesAutoresizingMaskIntoConstraints = false
    imageView.contentMode = .scaleAspectFill
    imageView.clipsToBounds = true
    contentView.addSubview(imageView)

    selectionBorderView.translatesAutoresizingMaskIntoConstraints = false
    selectionBorderView.isUserInteractionEnabled = false
    selectionBorderView.layer.borderWidth = 2.5
    selectionBorderView.layer.borderColor = UIColor.systemBlue.cgColor
    selectionBorderView.isHidden = true
    contentView.addSubview(selectionBorderView)

    // Generous 44x44 corner hit area housing the 26x26 visual Telegram-style selection circle.
    badgeButton.translatesAutoresizingMaskIntoConstraints = false
    badgeButton.addTarget(self, action: #selector(handleBadgeTap), for: .touchUpInside)
    contentView.addSubview(badgeButton)

    badgeCircle.translatesAutoresizingMaskIntoConstraints = false
    badgeCircle.isUserInteractionEnabled = false
    badgeCircle.layer.cornerRadius = 13
    badgeCircle.layer.borderWidth = 1.75
    badgeCircle.layer.borderColor = UIColor.white.cgColor
    badgeCircle.backgroundColor = UIColor.black.withAlphaComponent(0.22)
    badgeCircle.layer.shadowColor = UIColor.black.cgColor
    badgeCircle.layer.shadowOpacity = 0.28
    badgeCircle.layer.shadowRadius = 3
    badgeCircle.layer.shadowOffset = CGSize(width: 0, height: 1)
    badgeButton.addSubview(badgeCircle)

    badgeLabel.translatesAutoresizingMaskIntoConstraints = false
    badgeLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 13, weight: .bold)
    badgeLabel.textColor = .white
    badgeLabel.textAlignment = .center
    badgeCircle.addSubview(badgeLabel)

    durationBadge.translatesAutoresizingMaskIntoConstraints = false
    durationBadge.isUserInteractionEnabled = false
    durationBadge.backgroundColor = UIColor.black.withAlphaComponent(0.58)
    durationBadge.layer.cornerRadius = 9
    durationBadge.layer.cornerCurve = .continuous
    durationBadge.isHidden = true
    contentView.addSubview(durationBadge)

    durationLabel.translatesAutoresizingMaskIntoConstraints = false
    durationLabel.font = UIFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
    durationLabel.textColor = .white
    durationBadge.addSubview(durationLabel)

    busyScrim.translatesAutoresizingMaskIntoConstraints = false
    busyScrim.backgroundColor = UIColor.black.withAlphaComponent(0.35)
    busyScrim.isHidden = true
    contentView.addSubview(busyScrim)

    busySpinner.translatesAutoresizingMaskIntoConstraints = false
    busySpinner.color = .white
    busySpinner.hidesWhenStopped = true
    busyScrim.addSubview(busySpinner)

    NSLayoutConstraint.activate([
      imageView.topAnchor.constraint(equalTo: contentView.topAnchor),
      imageView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
      imageView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
      imageView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),

      selectionBorderView.topAnchor.constraint(equalTo: contentView.topAnchor),
      selectionBorderView.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
      selectionBorderView.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
      selectionBorderView.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),

      badgeButton.topAnchor.constraint(equalTo: contentView.topAnchor),
      badgeButton.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
      badgeButton.widthAnchor.constraint(equalToConstant: 44),
      badgeButton.heightAnchor.constraint(equalToConstant: 44),

      badgeCircle.topAnchor.constraint(equalTo: badgeButton.topAnchor, constant: 6),
      badgeCircle.trailingAnchor.constraint(equalTo: badgeButton.trailingAnchor, constant: -6),
      badgeCircle.widthAnchor.constraint(equalToConstant: 26),
      badgeCircle.heightAnchor.constraint(equalToConstant: 26),

      badgeLabel.centerXAnchor.constraint(equalTo: badgeCircle.centerXAnchor),
      badgeLabel.centerYAnchor.constraint(equalTo: badgeCircle.centerYAnchor),

      durationBadge.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -5),
      durationBadge.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -5),
      durationBadge.heightAnchor.constraint(equalToConstant: 18),

      durationLabel.leadingAnchor.constraint(equalTo: durationBadge.leadingAnchor, constant: 6),
      durationLabel.trailingAnchor.constraint(equalTo: durationBadge.trailingAnchor, constant: -6),
      durationLabel.centerYAnchor.constraint(equalTo: durationBadge.centerYAnchor),

      busyScrim.topAnchor.constraint(equalTo: contentView.topAnchor),
      busyScrim.leadingAnchor.constraint(equalTo: contentView.leadingAnchor),
      busyScrim.trailingAnchor.constraint(equalTo: contentView.trailingAnchor),
      busyScrim.bottomAnchor.constraint(equalTo: contentView.bottomAnchor),

      busySpinner.centerXAnchor.constraint(equalTo: busyScrim.centerXAnchor),
      busySpinner.centerYAnchor.constraint(equalTo: busyScrim.centerYAnchor),
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func prepareForReuse() {
    super.prepareForReuse()
    if imageRequestId != PHInvalidImageRequestID {
      PHImageManager.default().cancelImageRequest(imageRequestId)
      imageRequestId = PHInvalidImageRequestID
    }
    representedAssetIdentifier = nil
    onToggleBadge = nil
    imageView.image = nil
    durationBadge.isHidden = true
    setSelectionNumber(nil, animated: false)
    setBusy(false)
  }

  func configure(
    assetIdentifier: String,
    duration: TimeInterval?,
    selectionNumber: Int?,
    busy: Bool,
    onToggleBadge: @escaping () -> Void
  ) {
    representedAssetIdentifier = assetIdentifier
    self.onToggleBadge = onToggleBadge
    if let duration {
      let totalSeconds = max(0, Int(duration.rounded()))
      let minutes = totalSeconds / 60
      let seconds = totalSeconds % 60
      durationLabel.text = String(format: "%d:%02d", minutes, seconds)
      durationBadge.isHidden = false
    } else {
      durationBadge.isHidden = true
    }
    setSelectionNumber(selectionNumber, animated: false)
    setBusy(busy)
  }

  func setThumbnail(_ image: UIImage) {
    imageView.image = image
  }

  func setSelectionNumber(_ number: Int?, animated: Bool) {
    let selected = number != nil
    selectionBorderView.isHidden = !selected
    badgeLabel.text = number.map(String.init)
    badgeCircle.backgroundColor = selected
      ? UIColor.systemBlue
      : UIColor.black.withAlphaComponent(0.22)
    badgeCircle.layer.borderColor = UIColor.white.cgColor
    if animated {
      badgeCircle.transform = CGAffineTransform(scaleX: 0.8, y: 0.8)
      UIView.animate(
        withDuration: 0.22,
        delay: 0,
        usingSpringWithDamping: 0.65,
        initialSpringVelocity: 0.5,
        options: [.allowUserInteraction],
        animations: {
          self.badgeCircle.transform = .identity
        }
      )
    }
  }

  func setBusy(_ busy: Bool) {
    busyScrim.isHidden = !busy
    if busy {
      busySpinner.startAnimating()
    } else {
      busySpinner.stopAnimating()
    }
  }

  @objc private func handleBadgeTap() {
    onToggleBadge?()
  }
}
