import XCTest

@testable import BatonKit

final class MarkdownTests: XCTestCase {
    // MARK: - Tilde

    func testEscapeTildeMakesItLiteral() {
        // LLMs write ~ unescaped (paths, approximations); it must not become strikethrough.
        XCTAssertEqual(Markdown.escapeTilde("~/path and ~5"), "\\~/path and \\~5")
        XCTAssertEqual(Markdown.escapeTilde("~~struck~~"), "\\~\\~struck\\~\\~")
    }

    func testEscapeTildeLeavesAlreadyEscapedAlone() {
        XCTAssertEqual(Markdown.escapeTilde("\\~already"), "\\~already")
    }

    func testEscapeTildeSkipsInlineCode() {
        // A path inside a code span must not gain a visible backslash.
        XCTAssertEqual(Markdown.escapeTilde("run `~/code` now"), "run `~/code` now")
        // Tildes outside the span are still escaped.
        XCTAssertEqual(Markdown.escapeTilde("~x `~/y` ~z"), "\\~x `~/y` \\~z")
    }

    // MARK: - Blocks

    func testPlainTextIsOneParagraph() {
        XCTAssertEqual(Markdown.blocks(from: "hello world"), [.paragraph("hello world")])
    }

    func testBlankLineSplitsParagraphs() {
        XCTAssertEqual(
            Markdown.blocks(from: "one\n\ntwo"),
            [.paragraph("one"), .paragraph("two")]
        )
    }

    func testFencedCodeBlock() {
        let text = "before\n```\nlet x = 1\nlet y = 2\n```\nafter"
        XCTAssertEqual(
            Markdown.blocks(from: text),
            [.paragraph("before"), .code("let x = 1\nlet y = 2"), .paragraph("after")]
        )
    }

    func testCodeFenceWithLanguageTag() {
        let text = "```swift\nprint(1)\n```"
        XCTAssertEqual(Markdown.blocks(from: text), [.code("print(1)")])
    }

    func testTableIsParsed() {
        let text = "| Name | Age |\n| --- | --- |\n| Alice | 30 |\n| Bob | 25 |"
        XCTAssertEqual(
            Markdown.blocks(from: text),
            [.table(header: ["Name", "Age"], rows: [["Alice", "30"], ["Bob", "25"]])]
        )
    }

    func testTableSurroundedByText() {
        let text = "Results:\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nDone."
        XCTAssertEqual(
            Markdown.blocks(from: text),
            [
                .paragraph("Results:"),
                .table(header: ["A", "B"], rows: [["1", "2"]]),
                .paragraph("Done."),
            ]
        )
    }

    func testPipeLineWithoutDelimiterIsNotATable() {
        // A single line with a pipe but no `---` separator is just text.
        XCTAssertEqual(
            Markdown.blocks(from: "a | b | c"),
            [.paragraph("a | b | c")]
        )
    }

    func testTableCellsAreTrimmedAndInnerEmptyKept() {
        let text = "| a |  | c |\n|---|---|---|\n| 1 | 2 | 3 |"
        XCTAssertEqual(
            Markdown.blocks(from: text),
            [.table(header: ["a", "", "c"], rows: [["1", "2", "3"]])]
        )
    }

    func testEscapedPipeStaysInOneCell() {
        // `a \| b` is a shell pipeline / union type, not two columns.
        let text = "| cmd | note |\n|---|---|\n| a \\| b | pipe |"
        XCTAssertEqual(
            Markdown.blocks(from: text),
            [.table(header: ["cmd", "note"], rows: [["a | b", "pipe"]])]
        )
    }

    func testEmptyStringYieldsNoBlocks() {
        XCTAssertEqual(Markdown.blocks(from: ""), [])
        XCTAssertEqual(Markdown.blocks(from: "   \n  "), [])
    }

    // MARK: - Headings

    func testHeadingLevels() {
        XCTAssertEqual(Markdown.blocks(from: "# Title"), [.heading(level: 1, text: "Title")])
        XCTAssertEqual(Markdown.blocks(from: "## Sub"), [.heading(level: 2, text: "Sub")])
        XCTAssertEqual(Markdown.blocks(from: "### Deep"), [.heading(level: 3, text: "Deep")])
    }

    func testHeadingAmongParagraphs() {
        XCTAssertEqual(
            Markdown.blocks(from: "intro\n## Section\nbody"),
            [.paragraph("intro"), .heading(level: 2, text: "Section"), .paragraph("body")]
        )
    }

    func testHashWithoutSpaceIsNotHeading() {
        XCTAssertEqual(Markdown.blocks(from: "#hashtag"), [.paragraph("#hashtag")])
    }

    func testSevenHashesIsNotHeading() {
        XCTAssertEqual(Markdown.blocks(from: "####### too deep"), [.paragraph("####### too deep")])
    }
}
