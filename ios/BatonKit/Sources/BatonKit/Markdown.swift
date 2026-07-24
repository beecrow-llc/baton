import Foundation

/// A coarse block split of an agent's Markdown reply. Inline formatting inside a
/// paragraph is left to the renderer (AttributedString); tables and fenced code
/// are pulled out so they can be laid out natively (tables scroll horizontally).
public enum MarkdownBlock: Equatable {
    case paragraph(String)
    case heading(level: Int, text: String)
    case code(String)
    case table(header: [String], rows: [[String]])
}

public enum Markdown {
    /// Escape tildes so they render literally instead of as strikethrough. LLM
    /// output rarely escapes `~` (paths like `~/x`, approximations like `~5`,
    /// or stray `~~`), and unescaped runs corrupt the rest of the inline parse.
    /// Code spans are left untouched — a backslash inside `` `~/code` `` would
    /// render literally, so escaping is suspended between backticks.
    public static func escapeTilde(_ text: String) -> String {
        var out = ""
        out.reserveCapacity(text.count + 8)
        var prev: Character = " "
        var inCode = false
        for ch in text {
            if ch == "`" {
                inCode.toggle()
                out.append(ch)
            } else if ch == "~", !inCode, prev != "\\" {
                out.append("\\~")
            } else {
                out.append(ch)
            }
            prev = ch
        }
        return out
    }

    public static func blocks(from text: String) -> [MarkdownBlock] {
        let lines = text.components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var paragraph: [String] = []

        func flushParagraph() {
            let joined = paragraph.joined(separator: "\n").trimmingCharacters(
                in: .whitespacesAndNewlines
            )
            if !joined.isEmpty { blocks.append(.paragraph(joined)) }
            paragraph = []
        }

        var i = 0
        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.hasPrefix("```") {
                flushParagraph()
                var code: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                    code.append(lines[i])
                    i += 1
                }
                if i < lines.count { i += 1 }  // skip the closing fence only if present
                blocks.append(.code(code.joined(separator: "\n")))
                continue
            }

            if let heading = parseHeading(trimmed) {
                flushParagraph()
                blocks.append(heading)
                i += 1
                continue
            }

            if let (table, consumed) = parseTable(lines, from: i) {
                flushParagraph()
                blocks.append(table)
                i += consumed
                continue
            }

            if trimmed.isEmpty {
                flushParagraph()
                i += 1
                continue
            }

            paragraph.append(line)
            i += 1
        }
        flushParagraph()
        return blocks
    }

    // MARK: - Heading parsing

    private static func parseHeading(_ line: String) -> MarkdownBlock? {
        var level = 0
        var idx = line.startIndex
        while idx < line.endIndex, line[idx] == "#" {
            level += 1
            idx = line.index(after: idx)
        }
        // 1–6 hashes then a space then text, e.g. "## Section" (not "#hashtag").
        guard level >= 1, level <= 6, idx < line.endIndex, line[idx] == " " else { return nil }
        let text = String(line[idx...]).trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return nil }
        return .heading(level: level, text: text)
    }

    // MARK: - Table parsing

    private static func parseTable(
        _ lines: [String],
        from start: Int
    ) -> (MarkdownBlock, Int)? {
        guard start + 1 < lines.count else { return nil }
        let headerLine = lines[start]
        guard headerLine.contains("|"), isDelimiterRow(lines[start + 1]) else { return nil }

        let header = cells(headerLine)
        var rows: [[String]] = []
        var i = start + 2
        while i < lines.count, lines[i].contains("|"),
            !lines[i].trimmingCharacters(in: .whitespaces).isEmpty
        {
            rows.append(cells(lines[i]))
            i += 1
        }
        return (.table(header: header, rows: rows), i - start)
    }

    private static func isDelimiterRow(_ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.contains("-") else { return false }
        // Only pipes, dashes, colons and spaces — e.g. | --- | :--: |
        return t.allSatisfy { $0 == "|" || $0 == "-" || $0 == ":" || $0 == " " }
    }

    private static func cells(_ line: String) -> [String] {
        var parts = splitOnUnescapedPipes(line).map {
            $0.trimmingCharacters(in: .whitespaces)
        }
        if parts.first == "" { parts.removeFirst() }
        if parts.last == "" { parts.removeLast() }
        return parts
    }

    /// Split on `|` that isn't backslash-escaped, unescaping `\|` → `|` so a cell
    /// like `a \| b` (shell pipeline, union type) stays one column instead of two.
    private static func splitOnUnescapedPipes(_ line: String) -> [String] {
        var cells: [String] = []
        var current = ""
        var escaped = false
        for ch in line {
            if escaped {
                if ch != "|" { current.append("\\") }  // keep other backslashes literal
                current.append(ch)
                escaped = false
            } else if ch == "\\" {
                escaped = true
            } else if ch == "|" {
                cells.append(current)
                current = ""
            } else {
                current.append(ch)
            }
        }
        if escaped { current.append("\\") }
        cells.append(current)
        return cells
    }
}
