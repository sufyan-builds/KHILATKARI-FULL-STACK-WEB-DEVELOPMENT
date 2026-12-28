import asyncio
from typing import Optional, List
from datetime import datetime, timezone, date
from bson import ObjectId
from bson.errors import InvalidId
from pymongo.errors import DuplicateKeyError
from app.database import get_appointments_collection
from app.schemas.appointment import AppointmentCreate, AppointmentStatusUpdate, AppointmentStatus


def doc_to_dict(doc: dict) -> dict:
    if doc is None:
        return None
    doc["id"] = str(doc.pop("_id"))
    return doc


async def create_appointment(data: AppointmentCreate) -> dict:
    col = get_appointments_collection()
    now = datetime.now(timezone.utc)
    doc = {
        **data.model_dump(exclude={"requestId"}),
        "city": data.city.value,
        "status": AppointmentStatus.pending.value,
        "adminNotes": "",
        "createdAt": now,
        "updatedAt": now,
    }
    if data.requestId:
        doc["_id"] = ObjectId(data.requestId)
    try:
        # insert_one adds "_id" to doc, so there is no second query that could fail
        # after the request was already saved.
        await col.insert_one(doc)
    except DuplicateKeyError:
        # The same form was sent again because the first reply got lost. It is already
        # saved. Answer with what this caller sent, never with the stored record.
        pass
    return doc_to_dict(doc)


async def get_all_appointments(
    status: Optional[str] = None,
    city: Optional[str] = None,
    date_filter: Optional[str] = None,
    page: int = 1,
    limit: int = 20,
) -> dict:
    col = get_appointments_collection()
    query: dict = {}
    if status:
        query["status"] = status
    if city:
        query["city"] = city
    if date_filter:
        query["preferredDate"] = date_filter

    skip = (page - 1) * limit
    cursor = col.find(query).sort("createdAt", -1).skip(skip).limit(limit)

    async def _fetch_docs():
        return [doc_to_dict(doc) async for doc in cursor]

    total, appointments = await asyncio.gather(
        col.count_documents(query),
        _fetch_docs(),
    )
    return {"appointments": appointments, "total": total, "page": page, "pages": (total + limit - 1) // limit}


async def get_appointment_by_id(appt_id: str) -> Optional[dict]:
    col = get_appointments_collection()
    try:
        doc = await col.find_one({"_id": ObjectId(appt_id)})
        return doc_to_dict(doc) if doc else None
    except InvalidId:
        return None


async def update_appointment_status(appt_id: str, data: AppointmentStatusUpdate) -> Optional[dict]:
    col = get_appointments_collection()
    updates = {"status": data.status.value, "updatedAt": datetime.now(timezone.utc)}
    if data.adminNotes is not None:
        updates["adminNotes"] = data.adminNotes
    try:
        await col.update_one({"_id": ObjectId(appt_id)}, {"$set": updates})
        return await get_appointment_by_id(appt_id)
    except InvalidId:
        return None


async def get_appointment_stats() -> dict:
    col = get_appointments_collection()
    today_str = date.today().isoformat()

    city_pipeline = [
        {"$group": {"_id": "$city", "count": {"$sum": 1}}},
        {"$sort": {"count": -1}},
    ]

    async def _fetch_city_breakdown():
        breakdown = {}
        async for doc in col.aggregate(city_pipeline):
            breakdown[doc["_id"]] = doc["count"]
        return breakdown

    (
        pending,
        contacted,
        confirmed,
        completed,
        cancelled,
        total,
        today_count,
        upcoming,
        city_breakdown,
    ) = await asyncio.gather(
        col.count_documents({"status": "pending"}),
        col.count_documents({"status": "contacted"}),
        col.count_documents({"status": "confirmed"}),
        col.count_documents({"status": "completed"}),
        col.count_documents({"status": "cancelled"}),
        col.count_documents({}),
        col.count_documents({"preferredDate": today_str}),
        col.count_documents({
            "status": {"$in": ["confirmed", "contacted"]},
            "preferredDate": {"$gte": today_str},
        }),
        _fetch_city_breakdown(),
    )

    return {
        "totalAppointments": total,
        "pendingAppointments": pending,
        "contactedAppointments": contacted,
        "confirmedAppointments": confirmed,
        "completedAppointments": completed,
        "cancelledAppointments": cancelled,
        "todayAppointments": today_count,
        "upcomingAppointments": upcoming,
        "cityBreakdown": city_breakdown,
    }
