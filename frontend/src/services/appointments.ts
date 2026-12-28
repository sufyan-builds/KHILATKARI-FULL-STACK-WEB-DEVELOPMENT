import api from "./api";
import type { ApiResponse, Appointment, AppointmentCreate, AppointmentsResponse } from "../types";

const newRequestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");

// The same form sent again keeps its id, so the backend saves it once even if its
// first reply was lost. Any change to the form is a new request.
let lastForm = "";
let requestId = "";

export const appointmentsService = {
  async submit(data: AppointmentCreate): Promise<ApiResponse<Appointment>> {
    const form = JSON.stringify(data);
    if (form !== lastForm) {
      lastForm = form;
      requestId = newRequestId();
    }
    const res = await api.post("/appointments", { ...data, requestId });
    return res.data;
  },

  // Admin
  async adminGetAll(params?: {
    status?: string;
    city?: string;
    page?: number;
    limit?: number;
  }): Promise<ApiResponse<AppointmentsResponse>> {
    const res = await api.get("/admin/appointments", { params });
    return res.data;
  },

  async adminGetOne(id: string): Promise<ApiResponse<Appointment>> {
    const res = await api.get(`/admin/appointments/${id}`);
    return res.data;
  },

  async adminUpdateStatus(
    id: string,
    status: string,
    adminNotes?: string
  ): Promise<ApiResponse<Appointment>> {
    const res = await api.patch(`/admin/appointments/${id}/status`, { status, adminNotes });
    return res.data;
  },
};
