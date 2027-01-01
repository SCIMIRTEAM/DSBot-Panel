import json
import math
import re
import time
from collections import Counter

import llm_client as llm


def chunks(text):
    text = text.strip()
    while len(text) > 450:
        end = max((m.end() for m in re.finditer(r'\n(?=#)|\n|[。！？.]', text[:450])
                   if m.end() >= 350), default=400)
        yield text[:end]
        text = text[end-55:]
    if text:
        yield text


def tokens(text):
    for word in re.findall(r'[\u3400-\u9fff]+|[a-z0-9]+', text.lower()):
        if word.isascii():
            yield word
        else:
            yield from word
            yield from (word[i:i+2] for i in range(len(word)-1))


def bm25(query, rows):
    terms = set(tokens(query))
    if not terms or not rows:
        return []
    lengths, df = [], Counter()
    for row in rows:
        counts = Counter(tokens(row['content']))
        lengths.append(sum(counts.values()))
        df.update(terms.intersection(counts))
    avg = sum(lengths) / len(rows) or 1
    idf = {k: math.log(1 + (len(rows)-d+0.5)/(d+0.5)) for k, d in df.items()}
    scores = []
    # Re-tokenize one chunk at a time to bound memory on long queries.
    for row, size in zip(rows, lengths):
        counts = Counter(t for t in tokens(row['content']) if t in terms)
        if counts:
            score = sum(idf[k]*n*2.5/(n+1.5*(0.25+0.75*size/avg)) for k,n in counts.items())
            scores.append((score, row))
    return scores


def cosine(a, b):
    if len(a) != len(b):
        raise ValueError('向量维度不一致')
    return sum(x*y for x,y in zip(a,b)) / math.hypot(*a) / math.hypot(*b)


class Knowledge:
    def __init__(self, store):
        self.store = store

    def save(self, title, content, doc_id=None):
        if not title.strip() or len(title) > 100 or not content.strip() or len(json.dumps(content, ensure_ascii=False).encode()) > 180000:
            raise ValueError('文档为空或过长')
        parts = list(chunks(content))
        db = self.store.db
        with self.store.lock, db:
            if doc_id:
                if not db.execute('DELETE FROM kb_docs WHERE id=?', (doc_id,)).rowcount:
                    raise ValueError('文档不存在')
            # Bound both the page payload and parallel retrieval under MemoryMax.
            if (db.execute('SELECT count(*) FROM kb_docs').fetchone()[0] >= 300 or
                    db.execute('SELECT count(*) FROM kb_chunks').fetchone()[0] + len(parts) > 2000):
                raise ValueError('知识库容量已满')
            db.execute('INSERT INTO kb_docs VALUES(?,?,?,?)', (doc_id, title, content, time.time()))
            doc_id = db.execute('SELECT last_insert_rowid()').fetchone()[0]
            db.executemany('INSERT INTO kb_chunks VALUES(NULL,?,?,?,NULL)',
                           ((doc_id,i,t) for i,t in enumerate(parts)))
        return doc_id

    def delete(self, doc_id):
        with self.store.lock, self.store.db:
            self.store.db.execute('DELETE FROM kb_docs WHERE id=?', (doc_id,))

    def status(self):
        docs = self.store.rows("""SELECT d.id,title,updated_at,count(c.id) AS chunks,
            count(embedding_json) AS ready FROM kb_docs d LEFT JOIN kb_chunks c
            ON c.doc_id=d.id GROUP BY d.id ORDER BY updated_at DESC""")
        return dict(docs=docs, enabled=bool(llm.configured(self.store.config['embeddings'])))

    def reindex(self, doc_id=None):
        model = self.store.config['embeddings']
        if not llm.configured(model):
            raise ValueError('未配置向量模型')
        count = 0
        for row in self.store.rows('SELECT id,content FROM kb_chunks WHERE ? IS NULL OR doc_id=?',
                                   (doc_id, doc_id)):
            if model != self.store.config['embeddings']:
                raise ValueError('向量配置已更新')
            vec = llm.embed(model, row['content'])
            with self.store.lock, self.store.db:
                if model != self.store.config['embeddings']:
                    raise ValueError('向量配置已更新')
                count += self.store.db.execute('UPDATE kb_chunks SET embedding_json=? WHERE id=?',
                                               (json.dumps(vec), row['id'])).rowcount
        return dict(indexed=count)

    def search(self, query, model):
        rows = self.store.rows("""SELECT c.id,d.title,c.content,embedding_json IS NOT NULL AS ready
                                  FROM kb_chunks c JOIN kb_docs d ON c.doc_id=d.id""")
        scores = None
        if rows and llm.configured(model) and all(r['ready'] for r in rows):
            try:
                vec = llm.embed(model, query)
                scores = []
                for row in rows:
                    data = self.store.rows('SELECT embedding_json FROM kb_chunks WHERE id=?', (row['id'],))
                    scores.append((cosine(vec, json.loads(data[0]['embedding_json'])), row))
            except Exception:
                scores = None
        if scores is None:
            scores = bm25(query, rows)
        scores.sort(key=lambda pair: pair[0], reverse=True)
        return [dict(title=r['title'], content=r['content']) for _,r in scores[:model['topK']]]
