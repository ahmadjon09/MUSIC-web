from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def test_hugging_face_deploy_tracks_images_with_lfs():
    attributes = (ROOT / "server" / ".gitattributes").read_text()
    workflow = (ROOT / ".github" / "workflows" / "deploy-huggingface.yml").read_text()
    script = (ROOT / "scripts" / "deploy_hf.sh").read_text()

    assert "assets/*.jpg filter=lfs diff=lfs merge=lfs -text" in attributes
    assert "apt-get install -y --no-install-recommends git-lfs" in workflow
    assert "git -C space lfs install --local" in workflow
    assert "git-lfs" in script
    assert 'lfs install --local' in script
