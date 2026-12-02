-- Canonical MySQL 8.4 baseline; no backfill. V2 adds the optional Room metadata.
CREATE TABLE `accommodations` (
  `check_in_time` time DEFAULT NULL,
  `check_out_time` time DEFAULT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  `time_zone` varchar(50) NOT NULL DEFAULT 'Asia/Seoul',
  `city` varchar(100) DEFAULT NULL,
  `country` varchar(100) DEFAULT NULL,
  `name` varchar(100) NOT NULL,
  `region` varchar(100) DEFAULT NULL,
  `description` varchar(1000) NOT NULL,
  `address` varchar(255) NOT NULL,
  `status` enum('ACTIVE','INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  PRIMARY KEY (`id`),
  KEY `idx_accommodations_city_region_status_id` (`city`,`region`,`status`,`id`),
  KEY `idx_accommodations_region` (`region`),
  CONSTRAINT `chk_accommodations_operating_times` CHECK ((((`check_in_time` is null) and (`check_out_time` is null)) or ((`check_in_time` is not null) and (`check_out_time` is not null) and (`check_in_time` <> `check_out_time`)))),
  CONSTRAINT `chk_accommodations_required_text` CHECK (((char_length(trim(`name`)) > 0) and (char_length(trim(`description`)) > 0) and (char_length(trim(`address`)) > 0))),
  CONSTRAINT `chk_accommodations_time_zone` CHECK ((char_length(trim(`time_zone`)) > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `media_file_cleanup` (
  `attempts` int NOT NULL,
  `next_attempt_at` datetime(6) NOT NULL,
  `storage_key` varchar(41) NOT NULL,
  `last_failure` varchar(100) DEFAULT NULL,
  PRIMARY KEY (`storage_key`),
  KEY `idx_media_cleanup_due` (`next_attempt_at`,`storage_key`),
  CONSTRAINT `chk_media_cleanup_attempts` CHECK ((`attempts` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `members` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `email` varchar(255) NOT NULL,
  `password` varchar(255) NOT NULL,
  `role` enum('ADMIN','USER') NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_members_email` (`email`),
  CONSTRAINT `chk_members_required_text` CHECK (((char_length(trim(`email`)) > 0) and (char_length(`password`) > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `processed_reservation_events` (
  `aggregate_id` bigint NOT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  `processed_at` datetime(6) NOT NULL,
  `event_id` varchar(36) NOT NULL,
  `event_type` enum('RESERVATION_CANCELLED','RESERVATION_CHANGED','RESERVATION_CREATED') NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_processed_reservation_events_event_id` (`event_id`),
  CONSTRAINT `chk_processed_reservation_event_aggregate_id` CHECK ((`aggregate_id` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `reservation_outbox_events` (
  `event_version` int NOT NULL,
  `publish_attempts` int NOT NULL,
  `aggregate_id` bigint NOT NULL,
  `created_at` datetime(6) NOT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  `last_attempt_at` datetime(6) DEFAULT NULL,
  `published_at` datetime(6) DEFAULT NULL,
  `event_id` varchar(36) NOT NULL,
  `aggregate_type` varchar(50) NOT NULL,
  `last_error` varchar(1000) DEFAULT NULL,
  `event_type` enum('RESERVATION_CANCELLED','RESERVATION_CHANGED','RESERVATION_CREATED') NOT NULL,
  `payload` longtext NOT NULL,
  `status` enum('PENDING','PUBLISHED') NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_reservation_outbox_events_event_id` (`event_id`),
  KEY `idx_reservation_outbox_status_created` (`status`,`created_at`,`id`),
  CONSTRAINT `chk_reservation_outbox_event_values` CHECK (((`event_version` > 0) and (`publish_attempts` >= 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `accommodation_amenities` (
  `accommodation_id` bigint NOT NULL,
  `amenity` enum('BREAKFAST','GYM','PARKING','PET_FRIENDLY','POOL') NOT NULL,
  PRIMARY KEY (`accommodation_id`,`amenity`),
  CONSTRAINT `fk_accommodation_amenities_accommodation` FOREIGN KEY (`accommodation_id`) REFERENCES `accommodations` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `accommodation_booking_policies` (
  `max_advance_booking_days` int NOT NULL,
  `max_stay_nights` int NOT NULL,
  `min_advance_booking_days` int NOT NULL,
  `min_stay_nights` int NOT NULL,
  `accommodation_id` bigint NOT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_booking_policies_accommodation` (`accommodation_id`),
  CONSTRAINT `fk_booking_policies_accommodation` FOREIGN KEY (`accommodation_id`) REFERENCES `accommodations` (`id`),
  CONSTRAINT `chk_booking_policies_ranges` CHECK (((`min_stay_nights` >= 1) and (`max_stay_nights` >= `min_stay_nights`) and (`min_advance_booking_days` >= 0) and (`max_advance_booking_days` >= `min_advance_booking_days`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `accommodation_cancellation_policies` (
  `cancellation_deadline_days_before_check_in` int NOT NULL,
  `free_cancellation_days_before_check_in` int NOT NULL,
  `accommodation_id` bigint NOT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_cancellation_policies_accommodation` (`accommodation_id`),
  CONSTRAINT `fk_cancellation_policies_accommodation` FOREIGN KEY (`accommodation_id`) REFERENCES `accommodations` (`id`),
  CONSTRAINT `chk_cancellation_policies_period` CHECK (((`cancellation_deadline_days_before_check_in` >= 0) and (`free_cancellation_days_before_check_in` > `cancellation_deadline_days_before_check_in`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `rooms` (
  `capacity` int NOT NULL,
  `nightly_price` decimal(12,2) NOT NULL DEFAULT '0.00',
  `accommodation_id` bigint NOT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `status` enum('ACTIVE','INACTIVE') NOT NULL DEFAULT 'ACTIVE',
  PRIMARY KEY (`id`),
  KEY `idx_rooms_accommodation_status_id` (`accommodation_id`,`status`,`id`),
  CONSTRAINT `fk_rooms_accommodation` FOREIGN KEY (`accommodation_id`) REFERENCES `accommodations` (`id`),
  CONSTRAINT `chk_rooms_business_values` CHECK (((char_length(trim(`name`)) > 0) and (`capacity` >= 1) and (`nightly_price` >= 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `social_accounts` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `member_id` bigint NOT NULL,
  `provider_user_id` varchar(255) NOT NULL,
  `provider` enum('GOOGLE') NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_social_accounts_provider_user` (`provider`,`provider_user_id`),
  UNIQUE KEY `uk_social_accounts_member_provider` (`member_id`,`provider`),
  CONSTRAINT `fk_social_accounts_member` FOREIGN KEY (`member_id`) REFERENCES `members` (`id`),
  CONSTRAINT `chk_social_accounts_provider_user_id` CHECK ((char_length(trim(`provider_user_id`)) > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `cancellation_policy_fee_rules` (
  `fee_rate_percent` int NOT NULL,
  `min_days_before_check_in` int NOT NULL,
  `rule_order` int NOT NULL,
  `cancellation_policy_id` bigint NOT NULL,
  PRIMARY KEY (`cancellation_policy_id`,`rule_order`),
  CONSTRAINT `fk_cancellation_fee_rules_policy` FOREIGN KEY (`cancellation_policy_id`) REFERENCES `accommodation_cancellation_policies` (`id`),
  CONSTRAINT `cancellation_policy_fee_rules_chk_1` CHECK ((`fee_rate_percent` between 1 and 100)),
  CONSTRAINT `cancellation_policy_fee_rules_chk_2` CHECK ((`min_days_before_check_in` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `catalog_media` (
  `height` int NOT NULL,
  `sort_order` int NOT NULL,
  `width` int NOT NULL,
  `accommodation_id` bigint DEFAULT NULL,
  `byte_size` bigint NOT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  `room_id` bigint DEFAULT NULL,
  `storage_key` varchar(41) NOT NULL,
  `alt_text` varchar(300) NOT NULL,
  `source` varchar(500) NOT NULL,
  `rights_record` varchar(1000) NOT NULL,
  `format` enum('JPEG','PNG','WEBP') NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_catalog_media_storage_key` (`storage_key`),
  KEY `idx_catalog_media_accommodation_order` (`accommodation_id`,`sort_order`,`id`),
  KEY `idx_catalog_media_room_order` (`room_id`,`sort_order`,`id`),
  CONSTRAINT `fk_catalog_media_accommodation` FOREIGN KEY (`accommodation_id`) REFERENCES `accommodations` (`id`),
  CONSTRAINT `fk_catalog_media_room` FOREIGN KEY (`room_id`) REFERENCES `rooms` (`id`),
  CONSTRAINT `chk_catalog_media_dimensions` CHECK (((`width` between 1 and 8192) and (`height` between 1 and 8192) and (`byte_size` between 1 and 10485760))),
  CONSTRAINT `chk_catalog_media_order` CHECK ((`sort_order` >= 0)),
  CONSTRAINT `chk_catalog_media_owner` CHECK ((((`accommodation_id` is not null) and (`room_id` is null)) or ((`accommodation_id` is null) and (`room_id` is not null)))),
  CONSTRAINT `chk_catalog_media_text` CHECK (((char_length(trim(`alt_text`)) > 0) and (char_length(trim(`source`)) > 0) and (char_length(trim(`rights_record`)) > 0)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `reservations` (
  `cancellation_deadline_days_before_check_in` int NOT NULL DEFAULT '1',
  `cancellation_fee_amount` decimal(19,2) DEFAULT NULL,
  `check_in_date` date NOT NULL,
  `check_out_date` date NOT NULL,
  `free_cancellation_days_before_check_in` int NOT NULL DEFAULT '7',
  `guest_count` int NOT NULL DEFAULT '1',
  `nightly_price_snapshot` decimal(12,2) NOT NULL DEFAULT '0.00',
  `refund_amount` decimal(19,2) DEFAULT NULL,
  `total_amount` decimal(19,2) NOT NULL DEFAULT '0.00',
  `cancelled_at` datetime(6) DEFAULT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  `member_id` bigint NOT NULL,
  `room_id` bigint NOT NULL,
  `guest_phone` varchar(30) DEFAULT NULL,
  `reservation_number` varchar(40) NOT NULL,
  `guest_name` varchar(100) DEFAULT NULL,
  `guest_email` varchar(255) DEFAULT NULL,
  `status` enum('CANCELLED','CONFIRMED') NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_reservations_reservation_number` (`reservation_number`),
  KEY `idx_reservations_member_id` (`member_id`,`id`),
  KEY `fk_reservations_room` (`room_id`),
  CONSTRAINT `fk_reservations_member` FOREIGN KEY (`member_id`) REFERENCES `members` (`id`),
  CONSTRAINT `fk_reservations_room` FOREIGN KEY (`room_id`) REFERENCES `rooms` (`id`),
  CONSTRAINT `chk_reservations_business_values` CHECK (((`check_in_date` < `check_out_date`) and (`nightly_price_snapshot` >= 0) and (`total_amount` >= 0))),
  CONSTRAINT `chk_reservations_cancellation_policy_snapshot` CHECK (((`cancellation_deadline_days_before_check_in` >= 0) and (`free_cancellation_days_before_check_in` > `cancellation_deadline_days_before_check_in`))),
  CONSTRAINT `chk_reservations_cancellation_result` CHECK ((((`cancellation_fee_amount` is null) or (`cancellation_fee_amount` >= 0)) and ((`refund_amount` is null) or (`refund_amount` >= 0)))),
  CONSTRAINT `chk_reservations_guest_count` CHECK ((`guest_count` >= 1)),
  CONSTRAINT `chk_reservations_representative_guest` CHECK ((((`guest_name` is null) and (`guest_email` is null) and (`guest_phone` is null)) or ((`guest_name` is not null) and (`guest_email` is not null) and (`guest_phone` is not null) and (char_length(trim(`guest_name`)) > 0) and (char_length(trim(`guest_email`)) > 0) and (char_length(trim(`guest_phone`)) > 0)))),
  CONSTRAINT `chk_reservations_reservation_number` CHECK ((char_length(trim(`reservation_number`)) > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `room_amenities` (
  `room_id` bigint NOT NULL,
  `amenity` enum('AIR_CONDITIONER','WIFI') NOT NULL,
  PRIMARY KEY (`room_id`,`amenity`),
  CONSTRAINT `fk_room_amenities_room` FOREIGN KEY (`room_id`) REFERENCES `rooms` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `room_daily_prices` (
  `nightly_price` decimal(12,2) NOT NULL,
  `stay_date` date NOT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  `room_id` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_room_daily_prices_room_date` (`room_id`,`stay_date`),
  CONSTRAINT `fk_room_daily_prices_room` FOREIGN KEY (`room_id`) REFERENCES `rooms` (`id`),
  CONSTRAINT `chk_room_daily_prices_positive` CHECK ((`nightly_price` > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `room_inventories` (
  `inventory_date` date NOT NULL,
  `reserved_quantity` int NOT NULL DEFAULT '0',
  `total_quantity` int NOT NULL DEFAULT '0',
  `id` bigint NOT NULL AUTO_INCREMENT,
  `room_id` bigint NOT NULL,
  `version` bigint NOT NULL DEFAULT '0',
  `sale_status` enum('CLOSED','OPEN') NOT NULL DEFAULT 'OPEN',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_room_inventories_room_date` (`room_id`,`inventory_date`),
  CONSTRAINT `fk_room_inventories_room` FOREIGN KEY (`room_id`) REFERENCES `rooms` (`id`),
  CONSTRAINT `chk_room_inventories_quantities` CHECK (((`total_quantity` >= 0) and (`reserved_quantity` >= 0) and (`reserved_quantity` <= `total_quantity`)))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `reservation_cancellation_fee_snapshots` (
  `fee_rate_percent` int NOT NULL,
  `min_days_before_check_in` int NOT NULL,
  `rule_order` int NOT NULL,
  `reservation_id` bigint NOT NULL,
  PRIMARY KEY (`reservation_id`,`rule_order`),
  CONSTRAINT `fk_cancellation_fee_snapshots_reservation` FOREIGN KEY (`reservation_id`) REFERENCES `reservations` (`id`),
  CONSTRAINT `reservation_cancellation_fee_snapshots_chk_1` CHECK ((`fee_rate_percent` between 1 and 100)),
  CONSTRAINT `reservation_cancellation_fee_snapshots_chk_2` CHECK ((`min_days_before_check_in` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE `reservation_nights` (
  `price_snapshot` decimal(12,2) NOT NULL,
  `stay_date` date NOT NULL,
  `id` bigint NOT NULL AUTO_INCREMENT,
  `reservation_id` bigint NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_reservation_nights_reservation_date` (`reservation_id`,`stay_date`),
  CONSTRAINT `fk_reservation_nights_reservation` FOREIGN KEY (`reservation_id`) REFERENCES `reservations` (`id`),
  CONSTRAINT `chk_reservation_nights_price` CHECK ((`price_snapshot` >= 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
