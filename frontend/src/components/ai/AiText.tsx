/** The AI's text as the app shows it: paragraphs, "- " lists, **bold**, the names of things it read as links to
 * their pages, and [S1] citations. In the chat and the Emitter synopsis. */
import { Fragment, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ChatLink } from "../../api/ai";
import type { AiSource } from "../../api/ambiguity";
import { Cited } from "../ambiguity/AiDrafts";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Ids the model copied from its lookups: of no use to a reader.
const ID_IN_TEXT = / ?\[[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\]/g;

/** Text with the names it knows turned into links to their pages, and [S1]
 * citations. A name only counts as a whole word (not inside another). */
function Linked({ text, links, sources }: { text: string; links?: ChatLink[]; sources?: AiSource[] }) {
  if (!links?.length) return <Cited text={text} sources={sources} />;
  const byText = new Map(links.map((l) => [l.text, l.url]));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${links.map((l) => escape(l.text)).join("|")})(?![\\p{L}\\p{N}])`, "u");
  const parts = text.split(pattern);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <Link key={i} to={byText.get(part) ?? "#"} className="chat-link">
            {part}
          </Link>
        ) : (
          <Cited key={i} text={part} sources={sources} />
        ),
      )}
    </>
  );
}

/** The model's text: paragraphs, "- " lists, **bold**, names of things it
 * looked up as links, and [S1] citations. */
export function Formatted({ text, sources, links }: { text: string; sources?: AiSource[]; links?: ChatLink[] }) {
  const inline = (line: string) =>
    line
      .replace(ID_IN_TEXT, "")
      .split(/(\*\*[^*]+\*\*)/)
      .map((part, i) =>
        part.startsWith("**") && part.endsWith("**") ? (
          <strong key={i}>
            <Linked text={part.slice(2, -2)} links={links} sources={sources} />
          </strong>
        ) : (
          <Linked key={i} text={part} links={links} sources={sources} />
        ),
      );
  const item = /^\s*(?:[-*•]|\d+[.)])\s+/;
  const blocks: ReactNode[] = [];
  text
    .trim()
    .split(/\n\s*\n/)
    .forEach((block, b) => {
      // A block's runs of "- " lines are lists, its other lines paragraphs — so "**RF**" with its list under it,
      // without a blank line between, reads as a heading and a list.
      const runs: { list: boolean; lines: string[] }[] = [];
      for (const l of block.split("\n").filter((x) => x.trim())) {
        const list = item.test(l);
        if (runs.length && runs[runs.length - 1].list === list) runs[runs.length - 1].lines.push(l);
        else runs.push({ list, lines: [l] });
      }
      runs.forEach(({ list, lines }, r) => {
        const k = `${b}-${r}`;
        if (list) {
          const ordered = /^\s*\d/.test(lines[0]);
          const items = lines.map((l, i) => <li key={i}>{inline(l.replace(item, ""))}</li>);
          blocks.push(ordered ? <ol key={k}>{items}</ol> : <ul key={k}>{items}</ul>);
        } else {
          blocks.push(
            <p key={k}>
              {lines.map((l, i) => (
                <Fragment key={i}>
                  {i > 0 && <br />}
                  {inline(l)}
                </Fragment>
              ))}
            </p>,
          );
        }
      });
    });
  return <>{blocks}</>;
}
