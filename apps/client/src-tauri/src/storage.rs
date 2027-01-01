use serde::Deserialize;
use sqlx::SqlitePool;
use tauri_plugin_sql::DbInstances;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Batch {
    nodes: Vec<NodeRow>,
    delete_nodes: Vec<String>,
    definitions: Vec<(String, String)>,
    delete_definitions: Vec<String>,
    #[serde(default)]
    sync_state: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NodeRow {
    id: String,
    root_id: String,
    parent_id: Option<String>,
    updated_at: i64,
    deleted_at: Option<i64>,
    payload: String,
}

#[tauri::command]
pub(crate) async fn commit_snapshot(
    instances: tauri::State<'_, DbInstances>,
    batch: Batch,
) -> Result<(), String> {
    let pool = instances
        .0
        .read()
        .await
        .get("sqlite:inward_v2.db")
        .map(|tauri_plugin_sql::DbPool::Sqlite(pool)| pool.clone())
        .ok_or("Inward SQLite database is not open")?;
    commit(&pool, batch).await.map_err(|e| e.to_string())
}

async fn commit(pool: &SqlitePool, batch: Batch) -> Result<(), sqlx::Error> {
    // SQLx rolls back on drop for every error path before commit.
    let mut tx = pool.begin().await?;
    for row in batch.nodes {
        sqlx::query("INSERT OR REPLACE INTO nodes (id,root_id,parent_id,updated_at,deleted_at,payload) VALUES (?,?,?,?,?,?)")
            .bind(row.id).bind(row.root_id).bind(row.parent_id)
            .bind(row.updated_at).bind(row.deleted_at).bind(row.payload)
            .execute(&mut *tx).await?;
    }
    for id in batch.delete_nodes {
        sqlx::query("DELETE FROM nodes WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    for (id, payload) in batch.definitions {
        sqlx::query("INSERT OR REPLACE INTO property_defs (id,payload) VALUES (?,?)")
            .bind(id)
            .bind(payload)
            .execute(&mut *tx)
            .await?;
    }
    for id in batch.delete_definitions {
        sqlx::query("DELETE FROM property_defs WHERE id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("INSERT OR IGNORE INTO inward_meta (key) VALUES ('initialized')")
        .execute(&mut *tx)
        .await?;
    if let Some(payload) = batch.sync_state {
        sqlx::query("INSERT OR REPLACE INTO sync_state (key,payload) VALUES ('local',?)")
            .bind(payload)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::SqliteConnectOptions;

    fn tree(parent: &str, obsolete: &str) -> Batch {
        let ids: Vec<_> = (0..500).map(|i| format!("child{i}")).collect();
        let mut nodes = Vec::new();
        for id in ["left", "right"]
            .into_iter()
            .chain(ids.iter().map(String::as_str))
        {
            let child = id.starts_with("child");
            let children = if id == parent { ids.clone() } else { vec![] };
            let root = if child { parent } else { id };
            let owner = child.then(|| parent.to_string());
            nodes.push(NodeRow {
                id: id.into(),
                root_id: root.into(),
                parent_id: owner.clone(),
                updated_at: 42,
                deleted_at: None,
                payload: json!({"id":id,"rootId":root,"parentId":owner,"children":children})
                    .to_string(),
            });
        }
        nodes.push(NodeRow {
            id: format!("extra-{parent}"),
            root_id: format!("extra-{parent}"),
            parent_id: None,
            updated_at: 42,
            deleted_at: Some(42),
            payload: parent.into(),
        });
        Batch {
            nodes,
            delete_nodes: vec![format!("extra-{obsolete}")],
            definitions: vec![
                ("shared".into(), parent.into()),
                (parent.into(), parent.into()),
            ],
            delete_definitions: vec![obsolete.into()],
            sync_state: Some(
                json!({
                    "localVersion": if parent == "left" { 1 } else { 2 },
                    "outbox": { "node:child0": { "version": 1 } },
                    "cursors": {}
                })
                .to_string(),
            ),
        }
    }

    async fn check(pool: &SqlitePool, expected: Batch) {
        let actual: Vec<(String, String, Option<String>, i64, Option<i64>, String)> =
            sqlx::query_as(
                "SELECT id,root_id,parent_id,updated_at,deleted_at,payload FROM nodes ORDER BY id",
            )
            .fetch_all(pool)
            .await
            .unwrap();
        let mut rows: Vec<_> = expected
            .nodes
            .into_iter()
            .map(|r| {
                (
                    r.id,
                    r.root_id,
                    r.parent_id,
                    r.updated_at,
                    r.deleted_at,
                    r.payload,
                )
            })
            .collect();
        rows.sort();
        assert_eq!(actual, rows);
        let mut defs = expected.definitions;
        defs.sort();
        assert_eq!(
            sqlx::query_as::<_, (String, String)>(
                "SELECT id,payload FROM property_defs ORDER BY id"
            )
            .fetch_all(pool)
            .await
            .unwrap(),
            defs
        );
        let actual_sync_state: Option<(String,)> =
            sqlx::query_as("SELECT payload FROM sync_state WHERE key = 'local'")
                .fetch_optional(pool)
                .await
                .unwrap();
        assert_eq!(actual_sync_state.map(|row| row.0), expected.sync_state);
    }

    #[test]
    fn subtree_and_definitions_roll_back_and_retry_after_reopen() {
        tauri::async_runtime::block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let opts = SqliteConnectOptions::new()
                .filename(dir.path().join("notes.db"))
                .create_if_missing(true);
            let pool = SqlitePool::connect_with(opts.clone()).await.unwrap();
            for ddl in [
                "CREATE TABLE nodes(id TEXT PRIMARY KEY,root_id TEXT,parent_id TEXT,updated_at INTEGER,deleted_at INTEGER,payload TEXT)",
                "CREATE TABLE property_defs(id TEXT PRIMARY KEY,payload TEXT)",
                "CREATE TABLE inward_meta(key TEXT PRIMARY KEY)",
                "CREATE TABLE sync_state(key TEXT PRIMARY KEY,payload TEXT NOT NULL)",
            ] {
                sqlx::query(ddl).execute(&pool).await.unwrap();
            }
            commit(&pool, tree("left", "right")).await.unwrap();
            pool.close().await;
            for trigger in [
                "CREATE TRIGGER fault BEFORE INSERT ON nodes WHEN NEW.id='child250' BEGIN SELECT RAISE(ABORT,'injected'); END",
                "CREATE TRIGGER fault BEFORE DELETE ON property_defs WHEN OLD.id='left' BEGIN SELECT RAISE(ABORT,'injected'); END",
            ] {
                let pool = SqlitePool::connect_with(opts.clone()).await.unwrap();
                sqlx::query(trigger).execute(&pool).await.unwrap();
                let err = commit(&pool,tree("right","left")).await.unwrap_err();
                assert!(err.to_string().contains("injected"));
                pool.close().await;
                let pool = SqlitePool::connect_with(opts.clone()).await.unwrap();
                check(&pool,tree("left","right")).await;
                sqlx::query("DROP TRIGGER fault").execute(&pool).await.unwrap();
                pool.close().await;
            }
            let pool = SqlitePool::connect_with(opts.clone()).await.unwrap();
            commit(&pool, tree("right", "left")).await.unwrap();
            pool.close().await;
            let pool = SqlitePool::connect_with(opts).await.unwrap();
            check(&pool, tree("right", "left")).await;
            pool.close().await;
        });
    }
}
