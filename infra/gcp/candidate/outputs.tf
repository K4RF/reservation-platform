output "candidate" {
  description = "Non-secret resource identifiers for approved follow-up work (do not publish real plan/state)."
  value = {
    project_id      = var.project_id
    region          = var.region
    zone            = var.zone
    network         = google_compute_network.app.name
    instance        = google_compute_instance.app.name
    data_disk       = google_compute_disk.data.name
    runtime_account = google_service_account.runtime.email
    public_ingress  = var.public_ingress_approved
  }
}
