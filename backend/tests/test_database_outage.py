"""What visitors and admins get while MongoDB cannot be reached, and appointment resubmission."""
import asyncio
import os
import subprocess
import sys
from pathlib import Path

import pytest
from bson import ObjectId
from fastapi.testclient import TestClient
from pymongo.errors import DuplicateKeyError, ServerSelectionTimeoutError

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import database
from app.main import app
from app.routes import appointments as appointment_routes
from app.routes.admin.auth import get_current_admin, login_rate_limiter
from app.services import appointment_service, category_service, product_service

ID = "a" * 24
FORM = {
    "customerName": "Test Person", "phone": "03001234567", "city": "Lahore",
    "preferredDate": "2030-01-01", "preferredTime": "Morning", "collection": "Kamdani",
}


class Collection:
    """Every operation runs `behaviour`; inserted documents are kept."""
    name = "fake"

    def __init__(self, behaviour=None):
        self.behaviour, self.saved, self.calls = behaviour, {}, []

    def __getattr__(self, operation):
        async def run(*args, **kwargs):
            self.calls.append(operation)
            if self.behaviour:
                raise self.behaviour
        return run

    async def insert_one(self, doc):
        self.calls.append("insert_one")
        if self.behaviour:
            raise self.behaviour
        doc.setdefault("_id", ObjectId())
        if doc["_id"] in self.saved:
            raise DuplicateKeyError("duplicate")
        self.saved[doc["_id"]] = dict(doc)


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setitem(app.dependency_overrides, get_current_admin, lambda: "test_admin")
    appointment_routes.appointment_rate_limiter.history.clear()
    login_rate_limiter.history.clear()
    return TestClient(app, raise_server_exceptions=False)


def use(monkeypatch, collection):
    for module in (appointment_service, category_service, product_service):
        for name in dir(module):
            if name.startswith("get_") and name.endswith("_collection"):
                monkeypatch.setattr(module, name, lambda: collection)


@pytest.mark.parametrize("method,path,body", [
    ("get", "/api/products/some-piece", None),
    ("get", f"/api/admin/products/{ID}", None),
    ("put", f"/api/admin/products/{ID}", {"color": "Red"}),
    ("delete", f"/api/admin/products/{ID}", None),
    ("delete", f"/api/admin/categories/{ID}", None),
    ("get", f"/api/admin/appointments/{ID}", None),
    ("patch", f"/api/admin/appointments/{ID}/status", {"status": "confirmed"}),
    ("post", "/api/appointments", FORM),
])
def test_outage_is_temporary_not_missing(client, monkeypatch, method, path, body):
    use(monkeypatch, Collection(ServerSelectionTimeoutError("cluster0.secret-host.mongodb.net: timed out")))
    reply = client.request(method, path, json=body)
    assert reply.status_code == 503
    assert reply.headers["retry-after"] == "5"
    assert "mongodb.net" not in reply.text


def test_malformed_id_is_still_not_found(client, monkeypatch):
    use(monkeypatch, Collection())
    assert client.get("/api/admin/products/not-an-id").status_code == 404
    assert client.delete("/api/admin/products/not-an-id").status_code == 404


def test_same_request_id_is_saved_once(client, monkeypatch):
    collection = Collection()
    use(monkeypatch, collection)
    first = client.post("/api/appointments", json={**FORM, "requestId": ID})
    again = client.post("/api/appointments", json={**FORM, "requestId": ID})
    assert (first.status_code, again.status_code) == (201, 201)
    assert len(collection.saved) == 1
    assert "requestId" not in next(iter(collection.saved.values()))
    # Nothing is read back after saving, so a later failure cannot hide a saved request
    assert set(collection.calls) == {"insert_one"}


def test_reused_id_never_reveals_the_stored_request(client, monkeypatch):
    use(monkeypatch, Collection())
    client.post("/api/appointments", json={**FORM, "customerName": "Private Customer", "requestId": ID})
    reply = client.post("/api/appointments", json={**FORM, "requestId": ID})
    assert "Private Customer" not in reply.text


def test_request_id_is_optional_and_validated(client, monkeypatch):
    use(monkeypatch, Collection())
    assert client.post("/api/appointments", json=FORM).status_code == 201
    assert client.post("/api/appointments", json={**FORM, "requestId": "x"}).status_code == 422


def test_index_setup_uses_one_command_per_collection(monkeypatch):
    collection = Collection()
    for name in ("products", "categories", "appointments", "admins"):
        monkeypatch.setattr(database, f"get_{name}_collection", lambda: collection)
    asyncio.run(database.create_indexes())
    assert collection.calls == ["create_indexes"] * 4


def test_health_answers_head_without_the_database(client):
    assert client.head("/api/health").status_code == 200


def test_startup_does_not_load_the_cloudinary_sdk():
    code = "import app.main, sys; sys.exit('cloudinary' in sys.modules)"
    env = {**os.environ, "MONGODB_URI": "mongodb://127.0.0.1:1/", "SECRET_KEY": "local-test-only"}
    assert subprocess.run([sys.executable, "-c", code], cwd=Path(__file__).parent.parent, env=env).returncode == 0
