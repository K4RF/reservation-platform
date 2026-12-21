locals {
  prefix = "reservation-platform"
  labels = {
    application = "reservation-platform"
    environment = "candidate"
    managed_by  = "terraform"
  }
}

# No default VPC, project creation, API enablement, billing attachment, or IAM grants.
resource "google_compute_network" "app" {
  name                    = "${local.prefix}-vpc"
  auto_create_subnetworks = false
  routing_mode            = "REGIONAL"
}

resource "google_compute_subnetwork" "app" {
  name                     = "${local.prefix}-subnet"
  region                   = var.region
  network                  = google_compute_network.app.id
  ip_cidr_range            = var.subnet_cidr
  private_ip_google_access = true
}

# Dedicated runtime identity. Registry, secret, and monitoring grants are separate
# issues; no keys or broad project IAM roles belong in this root.
resource "google_service_account" "runtime" {
  account_id   = "reservation-runtime"
  display_name = "Reservation Platform runtime"
}

resource "google_compute_firewall" "iap_ssh" {
  name                    = "${local.prefix}-iap-ssh"
  network                 = google_compute_network.app.name
  direction               = "INGRESS"
  priority                = 1000
  source_ranges           = ["35.235.240.0/20"]
  target_service_accounts = [google_service_account.runtime.email]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

# The custom VPC otherwise retains the implied deny-ingress boundary.
# Opening the edge is an explicit second approval, not the default VM plan.
resource "google_compute_firewall" "public_ingress" {
  count                   = var.public_ingress_approved ? 1 : 0
  name                    = "${local.prefix}-public-web"
  network                 = google_compute_network.app.name
  direction               = "INGRESS"
  priority                = 1000
  source_ranges           = ["0.0.0.0/0"]
  target_service_accounts = [google_service_account.runtime.email]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}

# An IPv4 address permits approved outbound package/registry access. It incurs
# charges even while web ingress is closed. No extra NAT or load balancer here.
resource "google_compute_address" "edge" {
  name         = "${local.prefix}-ipv4"
  region       = var.region
  address_type = "EXTERNAL"
  network_tier = "PREMIUM"
  labels       = local.labels
}

# 30 GiB boot + 70 GiB persistent data matches the ADR's 100 GiB example.
# Formatting, mount identity, data-service setup and backup are separate gates.
resource "google_compute_disk" "data" {
  name   = "${local.prefix}-data"
  zone   = var.zone
  type   = "pd-balanced"
  size   = 70
  labels = local.labels

  lifecycle {
    prevent_destroy = true
  }
}

resource "google_compute_instance" "app" {
  name                = "${local.prefix}-app"
  zone                = var.zone
  machine_type        = "e2-standard-4"
  deletion_protection = true
  can_ip_forward      = false
  labels              = local.labels

  boot_disk {
    auto_delete = false
    initialize_params {
      image = var.boot_image
      size  = 30
      type  = "pd-balanced"
    }
  }

  attached_disk {
    source      = google_compute_disk.data.id
    device_name = "reservation-data"
    mode        = "READ_WRITE"
  }

  network_interface {
    subnetwork = google_compute_subnetwork.app.id
    access_config {
      nat_ip       = google_compute_address.edge.address
      network_tier = "PREMIUM"
    }
  }

  metadata = {
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  service_account {
    email  = google_service_account.runtime.email
    scopes = ["https://www.googleapis.com/auth/cloud-platform"]
  }

  lifecycle {
    prevent_destroy = true
  }
}
