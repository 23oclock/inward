import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const androidDir = path.join(__dirname, 'gen', 'android', 'app', 'src', 'main');

const mainActivityPath = path.join(
  androidDir,
  'java',
  'app',
  'inward',
  'notes',
  'MainActivity.kt',
);

const mainActivityContent = `package app.inward.notes

import android.graphics.Color
import android.os.Bundle
import android.view.View
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)

    val contentView = findViewById<View>(android.R.id.content)
    contentView.setBackgroundColor(Color.parseColor("#fbfaf8"))
    ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(
        bars.left,
        bars.top,
        bars.right,
        maxOf(bars.bottom, ime.bottom),
      )
      WindowInsetsCompat.CONSUMED
    }
  }
}
`;

fs.mkdirSync(path.dirname(mainActivityPath), { recursive: true });
fs.writeFileSync(mainActivityPath, mainActivityContent, 'utf8');

const manifestPath = path.join(androidDir, 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');
  if (!manifest.includes('android:windowSoftInputMode')) {
    manifest = manifest.replace(
      'android:name=".MainActivity"',
      'android:name=".MainActivity"\n            android:windowSoftInputMode="adjustResize"',
    );
    fs.writeFileSync(manifestPath, manifest, 'utf8');
  }
}

const bgDrawablePath = path.join(androidDir, 'res', 'drawable', 'ic_launcher_background.xml');
fs.mkdirSync(path.dirname(bgDrawablePath), { recursive: true });
fs.writeFileSync(
  bgDrawablePath,
  `<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <gradient
        android:angle="315"
        android:startColor="#FAF6EE"
        android:endColor="#EDE6D8"
        android:type="linear" />
</shape>
`,
  'utf8',
);

console.log('Patched Android MainActivity.kt (WindowInsets), AndroidManifest.xml (adjustResize), and launcher background.');
