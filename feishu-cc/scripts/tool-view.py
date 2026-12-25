"""What crapper, mutator and dryer see of each workspace's src/, for the gate's measured step (scripts/src/measured.ts).

    .tools/venv/bin/python -I scripts/tool-view.py <root> <workspace>...

Prints one JSON object. For every file under each workspace's src/, whatever its name or directory: whether each tool
picks it up, and for the files mutator picks up, the functions crapper scores (with their byte spans) and every
mutation site and decision point that lies in none of them. That code gets no CRAP score and no mutant.

It holds no judgement: it asks the pinned tools (scripts/quality-tools.txt) through the same calls their command lines
make, so it sees what they see. Two of those calls are private to the tools (crapper's decision test and mutator's
site discovery before it drops what no function owns); the tools step pins their versions, and a tool upgrade that
changes them fails here loudly. The gate's tests run it on scripts/fixtures/blind (scripts/test/e2e.test.ts).
"""

import json
import os
import sys
from pathlib import Path


def main(root: Path, workspaces: list[str]) -> None:
    # Before the tools import tree-sitter: the grammars install-tools.sh downloaded, not a cache under the home directory.
    os.environ["TREE_SITTER_LANGUAGE_PACK_CACHE_DIR"] = str(root / ".tools" / "tree-sitter")
    view = [workspace_view(root, path) for path in workspaces]
    print(json.dumps({"workspaces": view}))


def workspace_view(root: Path, path: str) -> dict:
    import crapper.discover
    import dryer.discover
    import mutator.sources
    from mutator.crapper_link import ensure_crapper

    tree = root / path
    src = tree / "src"
    # The calls the gate's commands make: `crapper src` and `mutator src` in the workspace, `dryer <path>/src` at the root.
    os.chdir(tree)
    by_crapper = names(crapper.discover.iter_source_files([Path("src")]), tree)
    by_mutator = names(mutator.sources.iter_source_files([Path("src")], Path("."), ensure_crapper()), tree)
    os.chdir(root)
    by_dryer = names(dryer.discover.iter_source_files([Path(path) / "src"]), tree)
    files = []
    for file in sorted(every_file(src)):
        name = file.relative_to(tree).as_posix()
        entry = {"path": name, "crapper": name in by_crapper, "mutator": name in by_mutator, "dryer": name in by_dryer}
        if entry["mutator"]:
            entry.update(measured(file, tree))
        files.append(entry)
    return {"path": path, "files": files}


def every_file(directory: Path) -> list[Path]:
    found = []
    for current, _, filenames in os.walk(directory):
        found.extend(Path(current) / name for name in filenames)
    return found


def names(files: list[Path], tree: Path) -> set[str]:
    return {file.resolve().relative_to(tree.resolve()).as_posix() for file in files}


def measured(file: Path, tree: Path) -> dict:
    from crapper.discover import language_of
    from crapper.languages import functions_in_file
    from crapper.languages.treesitter import descendants, parse
    from crapper.languages.typescript import _grammar, _is_decision
    from mutator.functions import sites_in_file
    from mutator.sites import discover_raw

    source = file.read_text(encoding="utf-8")
    language = language_of(file)
    relative = file.relative_to(tree).as_posix()
    functions = functions_in_file(language, source, relative, str(tree.resolve()))
    spans = [(f.start_byte, f.end_byte) for f in functions]
    owned = {(s.start, s.end, s.original, s.mutant) for s in sites_in_file(source, file, tree, relative)}
    unowned = [
        {"line": s.line, "start": s.start, "what": f"{s.original} -> {s.mutant}"}
        for s in discover_raw(source, language, relative)
        if (s.start, s.end, s.original, s.mutant) not in owned
    ]
    _, syntax = parse(source, _grammar(relative))
    for node in descendants(syntax.root_node):
        if _is_decision(node) and not any(start <= node.start_byte < end for start, end in spans):
            unowned.append({"line": node.start_point[0] + 1, "start": node.start_byte, "what": f"decision {node.type}"})
    return {
        "functions": [
            {
                "namespace": f.namespace,
                "name": f.name,
                "startLine": f.start_line,
                "endLine": f.end_line,
                "startByte": f.start_byte,
                "endByte": f.end_byte,
            }
            for f in functions
        ],
        "unmeasured": sorted(unowned, key=lambda u: u["start"]),
    }


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), sys.argv[2:])
