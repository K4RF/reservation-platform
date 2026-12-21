# Mocked local plans only: never authenticate or write cloud resources.
mock_provider "google" {
  mock_resource "google_service_account" {
    override_during = plan
    defaults = {
      email = "reservation-runtime@reservation-425-mock.iam.gserviceaccount.com"
    }
  }
}

variables {
  project_id         = "reservation-425-mock"
  approval_reference = "offline-mock-only"
  region             = "asia-northeast3"
  zone               = "asia-northeast3-a"
  boot_image         = "projects/ubuntu-os-cloud/global/images/ubuntu-2404-amd64-mock"
}

run "private_default" {
  command = plan

  assert {
    condition     = !google_compute_network.app.auto_create_subnetworks && google_compute_subnetwork.app.private_ip_google_access
    error_message = "A dedicated custom network and private Google access are required."
  }

  assert {
    condition     = length(google_compute_firewall.public_ingress) == 0 && toset(google_compute_firewall.iap_ssh.source_ranges) == toset(["35.235.240.0/20"]) && toset(one(google_compute_firewall.iap_ssh.allow).ports) == toset(["22"]) && one(google_compute_firewall.iap_ssh.allow).protocol == "tcp" && google_compute_firewall.iap_ssh.direction == "INGRESS"
    error_message = "Default ingress may only allow SSH through IAP, not public web or data ports."
  }

  assert {
    condition     = toset(google_compute_firewall.iap_ssh.target_service_accounts) == toset([google_service_account.runtime.email]) && one(google_compute_instance.app.service_account).email == google_service_account.runtime.email
    error_message = "IAP rules and VM must use the dedicated runtime identity."
  }

  assert {
    condition     = google_compute_instance.app.machine_type == "e2-standard-4" && google_compute_instance.app.deletion_protection && !google_compute_instance.app.can_ip_forward && google_compute_disk.data.size == 70 && one(google_compute_instance.app.boot_disk).initialize_params[0].size == 30 && !one(google_compute_instance.app.boot_disk).auto_delete
    error_message = "Keep the reviewed VM size and protected 100 GiB storage split."
  }

  assert {
    condition     = google_compute_instance.app.metadata["enable-oslogin"] == "TRUE" && google_compute_instance.app.metadata["block-project-ssh-keys"] == "TRUE" && one(google_compute_instance.app.shielded_instance_config).enable_secure_boot && one(google_compute_instance.app.shielded_instance_config).enable_vtpm && one(google_compute_instance.app.shielded_instance_config).enable_integrity_monitoring
    error_message = "OS Login, blocked project keys and shielded VM safeguards are required."
  }
}

run "explicit_web_gate" {
  command = plan

  variables {
    public_ingress_approved = true
    region                  = "asia-northeast1"
    zone                    = "asia-northeast1-a"
  }

  assert {
    condition     = length(google_compute_firewall.public_ingress) == 1 && toset(google_compute_firewall.public_ingress[0].source_ranges) == toset(["0.0.0.0/0"]) && one(google_compute_firewall.public_ingress[0].allow).protocol == "tcp" && toset(one(google_compute_firewall.public_ingress[0].allow).ports) == toset(["80", "443"]) && toset(google_compute_firewall.public_ingress[0].target_service_accounts) == toset([google_service_account.runtime.email]) && google_compute_firewall.public_ingress[0].direction == "INGRESS"
    error_message = "Explicitly approved public ingress must be limited to TCP 80/443."
  }
}

run "reject_spark_project" {
  command = plan
  variables {
    project_id = "reservation-platform-portfolio"
  }
  expect_failures = [var.project_id]
}

run "reject_unapproved_region" {
  command = plan
  variables {
    region = "us-central1"
    zone   = "us-central1-a"
  }
  expect_failures = [var.region]
}

run "reject_mismatched_zone" {
  command = plan
  variables {
    zone = "asia-northeast1-a"
  }
  expect_failures = [var.zone]
}

run "reject_missing_approval_reference" {
  command = plan
  variables {
    approval_reference = ""
  }
  expect_failures = [var.approval_reference]
}

run "reject_image_family" {
  command = plan
  variables {
    boot_image = "projects/ubuntu-os-cloud/global/images/family/ubuntu-2404-lts-amd64"
  }
  expect_failures = [var.boot_image]
}

run "reject_public_subnet" {
  command = plan
  variables {
    subnet_cidr = "8.8.8.0/24"
  }
  expect_failures = [var.subnet_cidr]
}

run "reject_non_network_subnet" {
  command = plan
  variables {
    subnet_cidr = "10.42.0.1/24"
  }
  expect_failures = [var.subnet_cidr]
}
