variable "project_id" {
  type        = string
  description = "Existing, explicitly approved dedicated GCP project (never the Spark project)."

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{4,28}[a-z0-9]$", var.project_id)) && var.project_id != "reservation-platform-portfolio"
    error_message = "Use a dedicated GCP project ID; the existing Spark portfolio project is forbidden."
  }
}

variable "approval_reference" {
  type        = string
  description = "Reference to the separate reviewed cost/region/scope approval. Not a credential."

  validation {
    condition     = length(trimspace(var.approval_reference)) > 0
    error_message = "An explicit approval reference is required for a dynamic deployment candidate."
  }
}

variable "region" {
  type        = string
  description = "Approved initial region (Seoul or Tokyo)."

  validation {
    condition     = contains(["asia-northeast3", "asia-northeast1"], var.region)
    error_message = "Select the approved Seoul or Tokyo region."
  }
}

variable "zone" {
  type        = string
  description = "Approved zone within the selected region."

  validation {
    condition     = contains(["${var.region}-a", "${var.region}-b", "${var.region}-c"], var.zone)
    error_message = "The zone must belong to the selected region."
  }
}

variable "subnet_cidr" {
  type        = string
  description = "Approved non-overlapping RFC1918 /24 for the dedicated VPC."
  default     = "10.42.0.0/24"

  validation {
    condition = try(cidrhost(var.subnet_cidr, 0) == split("/", var.subnet_cidr)[0], false) && can(regex(
      "^(10\\.|172\\.(1[6-9]|2[0-9]|3[01])\\.|192\\.168\\.).*/24$", var.subnet_cidr
    ))
    error_message = "Use an approved private IPv4 /24 subnet, not a public or overlapping range."
  }
}

variable "boot_image" {
  type        = string
  description = "Reviewed immutable AMD64 Linux image name, not an image family or latest alias."

  validation {
    condition     = can(regex("^projects/[a-z0-9-]+/global/images/[a-z0-9-]+$", var.boot_image))
    error_message = "Provide the exact projects/<project>/global/images/<image> reference."
  }
}

variable "public_ingress_approved" {
  type        = bool
  description = "Open TCP 80/443 only after the separate #428 HTTPS/host/rate-limit approval."
  default     = false
}
