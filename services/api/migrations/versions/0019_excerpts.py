"""Project excerpts and frozen content (P17)."""

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(r"""
        ALTER TABLE evidence RENAME TO excerpts;
        ALTER TABLE excerpts DROP CONSTRAINT ck_evidence_kind,
            ADD COLUMN title text, ADD COLUMN content jsonb NOT NULL DEFAULT '{}',
            ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
        ALTER INDEX ix_evidence_project_id RENAME TO ix_excerpts_project_id;
        DROP INDEX uq_evidence_hit, uq_evidence_stat_row;
        UPDATE excerpts SET updated_at = created_at;
        UPDATE excerpts SET kind='text',
            text=CASE WHEN text LIKE '% · %' THEN
                regexp_replace(text, '^(.*) · ([^·]+)$', '「\1」 ' || split_part(source, ' · ', 1) || ' \2')
                ELSE text END,
            ref=ref || jsonb_build_object('legacy_row',true)
            WHERE kind='stat_row';
    """)
    # Some early examples predate sentence snapshots. Recover the sentence when it still exists.
    op.execute("""
        UPDATE excerpts e SET ref=e.ref || jsonb_build_object(
            'sentence',s.text,'sentence_index',s.idx,
            'match',jsonb_build_array((e.ref->>'start_cp')::int-s.start_cp,(e.ref->>'end_cp')::int-s.start_cp))
        FROM sentences s WHERE e.kind='hit' AND NOT e.ref ? 'sentence'
            AND s.document_id=(e.ref->>'document_id')::uuid
            AND (e.ref->>'start_cp')::int >= s.start_cp AND (e.ref->>'end_cp')::int <= s.end_cp;
        UPDATE excerpts e SET kind='example',
            content=jsonb_build_object(
                'sentence',coalesce(ref->>'sentence',e.text),'match',coalesce(ref->'match','[0,0]'::jsonb),
                'aligned',coalesce(ref->'aligned','[]'::jsonb),'sentence_index',ref->'sentence_index',
                'document_title',coalesce(ref->>'document_title',(SELECT title FROM documents WHERE id=(ref->>'document_id')::uuid),split_part(source,' · ',1)),
                'corpus_name',coalesce((SELECT c.name FROM documents d JOIN corpora c ON d.corpus_id=c.id
                    WHERE d.id=(ref->>'document_id')::uuid),split_part(source,' · ',3))),
            ref=ref - ARRAY['sentence','match','aligned','sentence_index','document_title']
            WHERE kind='hit';
        ALTER TABLE excerpts ADD CONSTRAINT ck_excerpts_kind CHECK (kind IN ('example','table','figure','text'));
        CREATE UNIQUE INDEX uq_excerpts_example ON excerpts
            (project_id,(ref->>'document_id'),(ref->>'start_cp'),(ref->>'end_cp')) WHERE kind='example';
        CREATE UNIQUE INDEX uq_excerpts_row ON excerpts
            (project_id,(ref->>'stat_id'),md5(ref->>'row_key')) WHERE kind='table';
        ALTER TABLE note_refs DROP CONSTRAINT ck_note_ref_kind;
        UPDATE note_refs SET kind='excerpt',ref=CASE WHEN ref ? 'evidence_id'
            THEN (ref-'evidence_id') || jsonb_build_object('excerpt_id',ref->'evidence_id') ELSE ref END
            WHERE kind='evidence';
        ALTER TABLE note_refs ADD CONSTRAINT ck_note_ref_kind CHECK(kind IN ('search','stat','excerpt','chunk','term'));
        UPDATE jobs SET params=jsonb_set(params,'{source}','"excerpts"')
            WHERE kind='export' AND params->>'source'='evidence';
    """)


def downgrade():
    raise RuntimeError("旧版无法保存表和图，请还原升级前的备份")
