package junsik.reservation.service.media;

import static org.assertj.core.api.Assertions.*;

import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.time.Duration;
import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import junsik.reservation.config.MediaStorageProperties;

class LocalMediaStorageTest {

	@Test
	void unavailableRootIsNotMistakenForDeletedFile(@TempDir Path directory) throws Exception {
		Path root = directory.resolve("mount");
		String key = UUID.randomUUID() + ".png";
		var storage = new LocalMediaStorage(new MediaStorageProperties(root, Duration.ZERO));
		assertThatThrownBy(() -> storage.delete(key)).isInstanceOf(NoSuchFileException.class);
		assertThat(root).doesNotExist();
		Files.createDirectory(root);
		storage.delete(key); // Idempotent only within an available directory.
		storage.write(key, new byte[] {1, 2, 3});
		storage.delete(key);
		assertThat(root.resolve(key)).doesNotExist();
	}
}
