import os
import tempfile
import unittest
from unittest.mock import patch

import test_ai_chat_images as base
import images


@unittest.skipIf(base.Image is None, 'Pillow not installed')
class LocalImageTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        p = patch.object(images, 'SHARED_IMAGE_DIR', self.dir)
        p.start()
        self.addCleanup(p.stop)
        self.path = os.path.join(self.dir, '123_456.jpg')
        with open(self.path, 'wb') as f:
            f.write(base.picture((1600, 800)))

    def test_cq_file_path_is_loaded(self):
        text, found = images.parse('[CQ:image,file=' + self.path + ',subType=0,url=]', '1')
        self.assertEqual(text, '[图片]')
        self.assertEqual(found[0].url, self.path)
        data = found[0].load({'imageMaxKB': 10240})
        self.assertTrue(data.startswith('data:image/jpeg;base64,'))

    def test_rejects_paths_outside_shared_dir(self):
        link = os.path.join(self.dir, 'link.jpg')
        os.symlink('/etc/hostname', link)
        for value in ('/etc/passwd', self.dir + '/../x.jpg', self.dir + '/sub/x.jpg', 'file:///etc/passwd'):
            self.assertEqual(images.local_image(value), '', value)
        _, found = images.parse('[CQ:image,file=/etc/passwd]', '1')
        self.assertEqual(found[0].url, '')
        with self.assertRaises((ValueError, OSError)):
            images.read_local(link, 10 ** 7)
        with self.assertRaises(ValueError):
            images.read_local(self.path, 10)
