"""Document library for chatting with your files: text extraction, chunking, embeddings and search.

Search uses embeddings from the AI server when an embedding model is set (e.g. Ollama's nomic-embed-text),
and falls back to keyword search (BM25) otherwise.
"""
import io
import json
import math
import re
import threading
import time
import urllib.request
import uuid
import zipfile
from collections import Counter
from xml.etree import ElementTree

CHUNK_SIZE = 1200
CHUNK_OVERLAP = 200
WORD = re.compile(r"\w+")


def extract_text(name, data):
    ext = name.lower().rsplit(".", 1)[-1]
    if ext == "pdf":
        try:
            from pypdf import PdfReader
        except ImportError:
            raise ValueError("Reading PDFs needs the pypdf package: pip install pypdf")
        pages = PdfReader(io.BytesIO(data)).pages
        return "\n\n".join(f"[page {i}]\n{p.extract_text() or ''}" for i, p in enumerate(pages, 1))
    if ext == "docx":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            root = ElementTree.fromstring(z.read("word/document.xml"))
        ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        return "\n\n".join("".join(t.text or "" for t in p.iter(ns + "t")) for p in root.iter(ns + "p"))
    if b"\0" in data[:8000]:
        raise ValueError("Unsupported file type. Use PDF, DOCX or a text file.")
    return data.decode("utf-8", errors="replace")


def chunk_text(text):
    pieces = []
    for para in re.split(r"\n\s*\n", text):
        para = para.strip()
        step = CHUNK_SIZE - CHUNK_OVERLAP
        pieces += [para[i:i + CHUNK_SIZE] for i in range(0, len(para), step)] if len(para) > CHUNK_SIZE else [para]
    chunks, current = [], ""
    for p in filter(None, pieces):
        if current and len(current) + len(p) + 2 > CHUNK_SIZE:
            chunks.append(current)
            carry = current[-CHUNK_OVERLAP:].split(" ", 1)[-1]  # repeat some context from the previous chunk
            current = f"{carry}\n\n{p}" if len(carry) + len(p) + 2 <= CHUNK_SIZE else p
        else:
            current = f"{current}\n\n{p}" if current else p
    if current:
        chunks.append(current)
    return chunks


def bm25(query, texts, k1=1.5, b=0.75):
    docs = [Counter(WORD.findall(t.lower())) for t in texts]
    avg = sum(sum(d.values()) for d in docs) / max(len(docs), 1)
    terms = set(WORD.findall(query.lower()))
    df = {t: sum(1 for d in docs if t in d) for t in terms}
    scores = []
    for d in docs:
        length = sum(d.values())
        score = 0.0
        for t in terms:
            if d[t]:
                idf = math.log(1 + (len(docs) - df[t] + 0.5) / (df[t] + 0.5))
                score += idf * d[t] * (k1 + 1) / (d[t] + k1 * (1 - b + b * length / avg))
        scores.append(score)
    return scores


def cosine(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    return dot / (math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b)) or 1)


class Library:
    def __init__(self, folder, base_url, api_key):
        self.folder = folder
        self.base_url = base_url
        self.api_key = api_key
        self.lock = threading.Lock()

    def path(self, doc_id):
        return self.folder / f"{doc_id}.json" if re.fullmatch(r"[a-f0-9]{32}", doc_id) else None

    def embed(self, texts, model):
        vectors = []
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        for i in range(0, len(texts), 16):
            body = json.dumps({"model": model, "input": texts[i:i + 16]}).encode()
            req = urllib.request.Request(f"{self.base_url}/embeddings", data=body, headers=headers)
            with urllib.request.urlopen(req, timeout=300) as resp:
                data = json.loads(resp.read())["data"]
            vectors += [[round(x, 5) for x in d["embedding"]] for d in sorted(data, key=lambda d: d["index"])]
        return vectors

    def add(self, name, data, embed_model=""):
        text = extract_text(name, data)
        chunks = chunk_text(text)
        if not chunks:
            raise ValueError("No text found in this file. (Scanned PDFs need OCR first.)")
        vectors, embed_error = None, ""
        if embed_model:
            try:
                vectors = self.embed(chunks, embed_model)
            except Exception as e:
                embed_error = f"Couldn't create embeddings with {embed_model!r}, so keyword search will be used: {e}"
        doc = {"id": uuid.uuid4().hex, "name": name, "added": time.time(), "chars": len(text),
               "embed_model": embed_model if vectors else "",
               "chunks": [{"text": c, **({"vec": v} if vectors else {})} for c, v in zip(chunks, vectors or [None] * len(chunks))]}
        self.folder.mkdir(parents=True, exist_ok=True)
        with self.lock:
            self.path(doc["id"]).write_text(json.dumps(doc), encoding="utf-8")
        return {**self.meta(doc), "warning": embed_error}

    @staticmethod
    def meta(doc):
        return {"id": doc["id"], "name": doc["name"], "added": doc["added"], "chars": doc["chars"],
                "chunks": len(doc["chunks"]), "embed_model": doc["embed_model"]}

    def load(self, doc_id):
        p = self.path(doc_id)
        with self.lock:
            return json.loads(p.read_text(encoding="utf-8")) if p and p.exists() else None

    def list(self):
        docs = []
        with self.lock:
            for f in self.folder.glob("*.json"):
                try:
                    docs.append(self.meta(json.loads(f.read_text(encoding="utf-8"))))
                except (OSError, ValueError, KeyError):
                    pass
        return sorted(docs, key=lambda d: d["added"], reverse=True)

    def delete(self, doc_id):
        p = self.path(doc_id)
        with self.lock:
            if p and p.exists():
                p.unlink()

    def search(self, query, doc_ids, k=6):
        docs = [d for d in map(self.load, doc_ids) if d]
        chunks = [(d["name"], c) for d in docs for c in d["chunks"]]
        if not chunks:
            return []
        models = {d["embed_model"] for d in docs}
        scores = None
        if len(models) == 1 and "" not in models:
            try:
                q = self.embed([query], models.pop())[0]
                scores = [cosine(q, c["vec"]) for _, c in chunks]
            except Exception:
                pass  # embedding model unavailable right now; use keywords instead
        if scores is None:
            scores = bm25(query, [c["text"] for _, c in chunks])
        ranked = sorted(zip(scores, chunks), key=lambda x: x[0], reverse=True)[:k]
        return [{"doc": name, "text": c["text"], "score": round(s, 4)} for s, (name, c) in ranked if s > 0]
