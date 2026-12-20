import Foundation

struct ProbeResult: Encodable {
    let rootCreated: Bool
    let coordinatedWrite: Bool
    let readBackMatches: Bool
    let isUbiquitous: Bool?
    let uploaded: Bool?
    let uploading: Bool?
    let hasUnresolvedConflicts: Bool?
    let downloadingStatus: String?
    let coordinatedRename: Bool
    let renamedStillUbiquitous: Bool?
    let hardLinkCreated: Bool
    let hardLinkSameInode: Bool?
    let hardLinkCleaned: Bool
    let cleanedUp: Bool
    let passed: Bool
    let failures: [String]
    let note: String
}

struct ResourceFacts {
    var isUbiquitous: Bool? = nil
    var uploaded: Bool? = nil
    var uploading: Bool? = nil
    var hasUnresolvedConflicts: Bool? = nil
    var downloadingStatus: String? = nil
}

func resourceFacts(_ url: URL) -> ResourceFacts {
    do {
        let values = try url.resourceValues(forKeys: [
            .isUbiquitousItemKey,
            .ubiquitousItemIsUploadedKey,
            .ubiquitousItemIsUploadingKey,
            .ubiquitousItemHasUnresolvedConflictsKey,
            .ubiquitousItemDownloadingStatusKey,
        ])
        return ResourceFacts(
            isUbiquitous: values.isUbiquitousItem,
            uploaded: values.ubiquitousItemIsUploaded,
            uploading: values.ubiquitousItemIsUploading,
            hasUnresolvedConflicts: values.ubiquitousItemHasUnresolvedConflicts,
            downloadingStatus: values.ubiquitousItemDownloadingStatus?.rawValue
        )
    } catch {
        return ResourceFacts()
    }
}

guard CommandLine.arguments.count == 2 else {
    fputs("usage: probe.swift <iCloud Drive directory>\n", stderr)
    exit(2)
}

let fm = FileManager.default
let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    .appendingPathComponent("DSH-Patent-Probe-\(UUID().uuidString)", isDirectory: true)
var created = false
var wrote = false
var readBack = false
var renamed = false
var hardLinkCreated = false
var hardLinkSameInode: Bool? = nil
var hardLinkCleaned = false
var cleaned = false
var facts = ResourceFacts()
var renamedFacts = ResourceFacts()
let coordinator = NSFileCoordinator()
let payload = "DSH Patent synthetic iCloud probe \(UUID().uuidString)\n"
let original = root.appendingPathComponent("probe.txt")
let renamedURL = root.appendingPathComponent("probe-renamed.txt")
let linkSource = root.appendingPathComponent("link-source.txt")
let linkTarget = root.appendingPathComponent("link-target.txt")

do {
    try fm.createDirectory(at: root, withIntermediateDirectories: false)
    created = true
    var writeCoordinationError: NSError?
    coordinator.coordinate(writingItemAt: original, options: .forReplacing, error: &writeCoordinationError) { coordinatedURL in
        do {
            try Data(payload.utf8).write(to: coordinatedURL, options: .atomic)
            wrote = true
        } catch {
            fputs("write failed: \(error)\n", stderr)
        }
    }
    if writeCoordinationError != nil { wrote = false }
    if let text = try? String(contentsOf: original, encoding: .utf8) {
        readBack = text == payload
    }
    for _ in 0..<30 {
        facts = resourceFacts(original)
        if facts.uploaded == true || (facts.isUbiquitous == false && facts.uploading == false) { break }
        Thread.sleep(forTimeInterval: 1)
    }
    var renameError: NSError?
    coordinator.coordinate(writingItemAt: original, options: .forMoving, error: &renameError) { _ in
        do {
            try fm.moveItem(at: original, to: renamedURL)
            renamed = true
        } catch {
            fputs("rename failed: \(error)\n", stderr)
        }
    }
    if renameError != nil { renamed = false }
    renamedFacts = resourceFacts(renamedURL)
    try? fm.removeItem(at: renamedURL)
    try? Data(payload.utf8).write(to: linkSource, options: .atomic)
    do {
        try fm.linkItem(at: linkSource, to: linkTarget)
        hardLinkCreated = true
    } catch {
        fputs("hard link failed: \(error)\n", stderr)
    }
    if hardLinkCreated,
       let sourceAttributes = try? fm.attributesOfItem(atPath: linkSource.path),
       let targetAttributes = try? fm.attributesOfItem(atPath: linkTarget.path),
       let sourceInode = sourceAttributes[.systemFileNumber] as? NSNumber,
       let targetInode = targetAttributes[.systemFileNumber] as? NSNumber,
       let sourceText = try? String(contentsOf: linkSource, encoding: .utf8),
       let targetText = try? String(contentsOf: linkTarget, encoding: .utf8) {
        hardLinkSameInode = sourceInode == targetInode && sourceText == payload && targetText == payload
    }
    try? fm.removeItem(at: root)
    hardLinkCleaned = !fm.fileExists(atPath: linkSource.path) && !fm.fileExists(atPath: linkTarget.path)
    cleaned = !fm.fileExists(atPath: root.path)
} catch {
    fputs("probe failed: \(error)\n", stderr)
}

var failures: [String] = []
if !created { failures.append("probe directory was not created") }
if !wrote { failures.append("coordinated write failed") }
if !readBack { failures.append("read-back content did not match") }
if facts.isUbiquitous != true { failures.append("file was not recognized as an iCloud item") }
if !renamed { failures.append("coordinated rename failed") }
if renamedFacts.isUbiquitous != true { failures.append("renamed file was no longer an iCloud item") }
if !hardLinkCreated { failures.append("hard link creation failed") }
if hardLinkSameInode != true { failures.append("hard link did not preserve the same inode and content") }
if !hardLinkCleaned { failures.append("hard link probe files were not cleaned") }
if !cleaned { failures.append("synthetic probe directory was not cleaned") }

let result = ProbeResult(
    rootCreated: created,
    coordinatedWrite: wrote,
    readBackMatches: readBack,
    isUbiquitous: facts.isUbiquitous,
    uploaded: facts.uploaded,
    uploading: facts.uploading,
    hasUnresolvedConflicts: facts.hasUnresolvedConflicts,
    downloadingStatus: facts.downloadingStatus,
    coordinatedRename: renamed,
    renamedStillUbiquitous: renamedFacts.isUbiquitous,
    hardLinkCreated: hardLinkCreated,
    hardLinkSameInode: hardLinkSameInode,
    hardLinkCleaned: hardLinkCleaned,
    cleanedUp: cleaned,
    passed: failures.isEmpty,
    failures: failures,
    note: "Synthetic content only. No account changes or cross-device conflict was induced."
)
let encoder = JSONEncoder()
encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
let data = try encoder.encode(result)
print(String(decoding: data, as: UTF8.self))
if !failures.isEmpty {
    fputs("iCloud probe failed: \(failures.joined(separator: "; "))\n", stderr)
    exit(1)
}
