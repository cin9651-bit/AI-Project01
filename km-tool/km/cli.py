import argparse
import sys
from pathlib import Path

from km.ingest.local_folder import ingest_folder
from km.rag import answer_question


def main():
    parser = argparse.ArgumentParser(prog="km.cli")
    subparsers = parser.add_subparsers(dest="command", required=True)

    ingest_parser = subparsers.add_parser("ingest", help="Ingest a folder of documents")
    ingest_parser.add_argument("folder", type=Path)
    ingest_parser.add_argument("--sensitive", action="store_true", help="Mark all files in this batch as sensitive")

    ask_parser = subparsers.add_parser("ask", help="Ask a question against the knowledge base")
    ask_parser.add_argument("question", type=str)

    args = parser.parse_args()

    if args.command == "ingest":
        doc_count, chunk_count = ingest_folder(args.folder, sensitive=args.sensitive)
        print(f"Ingested {doc_count} documents, {chunk_count} chunks")
    elif args.command == "ask":
        result = answer_question(args.question)
        if result["answer"] is None:
            print(f"0 non-sensitive matches — {result['note']}")
            print(f"({len(result['sensitive_matches'])} sensitive-flagged matches found, not sent to AI)")
        else:
            print(result["answer"])
            if result["sources"]:
                print(f"\n[grounded in {len(result['sources'])} chunk(s)]")


if __name__ == "__main__":
    sys.exit(main())
