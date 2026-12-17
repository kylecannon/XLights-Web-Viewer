// Loads an xlights_rgbeffects.xml with xLights' own ModelManager and prints,
// as JSON on stdout, where the house preview draws every light.
//
//   xlights_oracle_dump <xlights_rgbeffects.xml> <xLights commit> <layout sha256>
//                       [<networks sha256> <show folder>]
//
// The commit and the sha256 of the layout (and of the networks file) are
// copied into the JSON, so the test can tell a stale dump from a mismatch.
// With a show folder, its xlights_networks.xml is loaded first, as xLights
// loads a show (OutputManager::Load), so controller-relative start channels
// resolve.
//
// Per model (sorted by name, as ModelManager keeps them): name, DisplayAs as
// written in the file, the type xLights resolved it to, the 0-based start
// channel and, per node in node order, the node's 0-based start channel and
// each coord as [x, y, z, bufX, bufY]. x, y, z are world positions as
// Model::DisplayModelOnWindow draws them (Model.cpp:3459): the node's
// screenX/Y/Z through the model's screen-location matrix after
// PrepareToDraw(is_3d, false), flattened to z = 0 in 2D. Boxed models draw
// with BoxedScreenLocation::ApplyModelViewMatrices, whose matrix is
// GetModelViewMatrix(is_3d); the other locations draw with the matrix their
// TranslatePoint applies. is_3d is the layout's LayoutMode3D setting
// (TabSequence.cpp:682).
//
// DMX models draw shapes in place of their nodes. When the layout's root has
// an <oracleFrames> element (one <frame> per frame, each with
// <set ch="<1-based channel>" values="v,v,..."/> children; every other channel
// is 0), each DMX model also gets "draws": per frame, what the house preview
// draws for it (ModelPreview::Render with frame data: SetNodeChannelValues on
// every node, then DisplayModelOnWindow(preview, ctx, solid, transparent,
// is_3d)), recorded by a graphics context built on xLights' own GPU-free one
// (tests/unit/core/test_modelcore_fakegfx.h) that keeps the matrix stack: per
// program, solid then transparent, the draw calls in order, each with its
// vertices in world space as [x, y, z, r, g, b, a] (lines and triangles) or
// [x, y, z, u, v] with the texture's file, brightness and alpha (textures),
// z = 0 in 2D. Each model is drawn once with every channel 0 before the
// frames, so images are loaded as they are on every draw after xLights'
// first, and the frames are then drawn in order on the same model, as
// playback does (a servo at 0 holds the frame before).

#include <cstdio>
#include <map>
#include <set>
#include <string>

#include <pugixml.hpp>
#include <spdlog/sinks/stdout_sinks.h>
#include <spdlog/spdlog.h>

#include "models/BoxedScreenLocation.h"
#include "models/Model.h"
#include "models/ModelManager.h"
#include "models/Node.h"
#include "outputs/OutputManager.h"
#include "utils/FileUtils.h"
#include "/xlights/tests/unit/core/test_modelcore_fakegfx.h"

#include <glm/gtc/matrix_transform.hpp>
#include <vector>

namespace {

// Where the Dockerfile unpacks the xLights commit; its resources/ holds the
// controller definitions (resources/controllers) a networks file refers to.
constexpr const char* XLIGHTS_RESOURCES = "/xlights/resources";

std::string Json(const std::string& s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') {
            out += '\\';
            out += (char)c;
        } else if (c < 0x20) {
            char buf[8];
            snprintf(buf, sizeof(buf), "\\u%04x", c);
            out += buf;
        } else {
            out += (char)c;
        }
    }
    return out + "\"";
}

std::string Num(float v) {
    if (v == 0.0f) v = 0.0f; // no "-0"
    char buf[32];
    snprintf(buf, sizeof(buf), "%.9g", (double)v);
    return buf;
}

// One recorded draw call.
struct Call {
    const char* kind; // "lines", "triangles" or "texture"
    std::vector<std::vector<float>> v;
    std::string image;
    int bright = 0, alpha = 0;
};

// fakegfx::FakeContext with the matrix stack kept: every matrix operation
// multiplies the current matrix on the right, as xlMetalGraphicsContext does
// for the model and view matrices (ScaleViewMatrix included: it lands between
// the transforms before it and those after it), and each draw records its
// vertices through it.
struct MatrixContext : fakegfx::FakeContext {
    glm::mat4 m{ 1.0f };
    std::vector<glm::mat4> stack;
    std::vector<Call>* out = nullptr;
    bool flat = false;

    xlGraphicsContext* PushMatrix() override { stack.push_back(m); return this; }
    xlGraphicsContext* PopMatrix() override {
        if (!stack.empty()) {
            m = stack.back();
            stack.pop_back();
        }
        return this;
    }
    xlGraphicsContext* Translate(float x, float y, float z) override { m = glm::translate(m, glm::vec3(x, y, z)); return this; }
    // xlMetalGraphicsContext::Rotate: degrees, turned with 3.14159f
    xlGraphicsContext* Rotate(float a, float x, float y, float z) override { m = glm::rotate(m, a * 3.14159f / 180.0f, glm::vec3(x, y, z)); return this; }
    xlGraphicsContext* Scale(float x, float y, float z) override { m = glm::scale(m, glm::vec3(x, y, z)); return this; }
    xlGraphicsContext* ApplyMatrix(const glm::mat4& a) override { m = m * a; return this; }
    xlGraphicsContext* SetModelMatrix(const glm::mat4& a) override { m = m * a; return this; }
    xlGraphicsContext* SetCamera(const glm::mat4& a) override { m = m * a; return this; }
    xlGraphicsContext* ScaleViewMatrix(float x, float y, float z) override { m = glm::scale(m, glm::vec3(x, y, z)); return this; }
    xlGraphicsContext* TranslateViewMatrix(float x, float y, float z) override { m = glm::translate(m, glm::vec3(x, y, z)); return this; }

    glm::vec3 World(float x, float y, float z) const {
        glm::vec4 w = m * glm::vec4(x, y, z, 1.0f);
        return glm::vec3(w.x, w.y, flat ? 0.0f : w.z);
    }
    void Colored(const char* kind, xlVertexColorAccumulator* va, int s, int c) {
        auto* rec = static_cast<fakegfx::RecCVA*>(va);
        int end = c < 0 ? (int)rec->v.size() : s + c;
        Call call{ kind };
        for (int i = s; i < end && i < (int)rec->v.size(); ++i) {
            const auto& p = rec->v[i];
            glm::vec3 w = World(p.x, p.y, p.z);
            call.v.push_back({ w.x, w.y, w.z, (float)p.c.red, (float)p.c.green, (float)p.c.blue, (float)p.c.alpha });
        }
        if (out != nullptr && !call.v.empty()) out->push_back(call);
    }
    xlGraphicsContext* drawLines(xlVertexColorAccumulator* v, int s, int c) override { Colored("lines", v, s, c); return this; }
    xlGraphicsContext* drawTriangles(xlVertexColorAccumulator* v, int s, int c) override { Colored("triangles", v, s, c); return this; }
    // xlMetalGraphicsContext::drawTexture: two triangles, in its vertex order.
    xlGraphicsContext* drawTexture(xlTexture* t, float x, float y, float x2, float y2, float tx, float ty, float tx2, float ty2,
                                   bool, int brightness, int alpha) override {
        Call call{ "texture" };
        const float q[6][4] = { { x, y, tx, ty }, { x2, y, tx2, ty }, { x2, y2, tx2, ty2 }, { x, y, tx, ty }, { x, y2, tx, ty2 }, { x2, y2, tx2, ty2 } };
        for (const auto& c : q) {
            glm::vec3 w = World(c[0], c[1], 0.0f);
            call.v.push_back({ w.x, w.y, w.z, c[2], c[3] });
        }
        call.image = t != nullptr ? t->GetName() : "";
        call.bright = brightness;
        call.alpha = alpha;
        if (out != nullptr) out->push_back(call);
        return this;
    }
    xlTexture* createTexture(const xlImage&, const std::string& name, bool) override {
        auto* t = new fakegfx::FakeTexture();
        t->SetName(name);
        return t;
    }
};

// fakegfx::FakePreview drawing through a MatrixContext.
struct MatrixPreview : fakegfx::FakePreview {
    MatrixContext mctx;
    MatrixPreview(bool is3d) : fakegfx::FakePreview(1000, 1000, is3d) { mctx.flat = !is3d; }
    xlGraphicsContext* getCurrentGraphicsContext() override { return &mctx; }
};

std::string CallsJson(const std::vector<Call>& calls) {
    std::string out = "[";
    for (size_t i = 0; i < calls.size(); ++i) {
        const Call& c = calls[i];
        out += std::string(i == 0 ? "" : ", ") + "{\"kind\": \"" + c.kind + "\"";
        if (std::string(c.kind) == "texture") {
            out += ", \"image\": " + Json(c.image) + ", \"bright\": " + std::to_string(c.bright) + ", \"alpha\": " + std::to_string(c.alpha);
        }
        out += ", \"v\": [";
        for (size_t k = 0; k < c.v.size(); ++k) {
            out += k == 0 ? "[" : ", [";
            for (size_t j = 0; j < c.v[k].size(); ++j) out += (j == 0 ? "" : ", ") + Num(c.v[k][j]);
            out += "]";
        }
        out += "]}";
    }
    return out + "]";
}

// What the house preview draws for model m with the channels in data.
std::string DrawJson(Model* m, const std::vector<unsigned char>& data, bool is3d) {
    for (uint32_t n = 0; n < m->GetNodeCount(); ++n) {
        int32_t start = m->NodeStartChannel(n);
        unsigned char zero[4] = { 0, 0, 0, 0 };
        m->SetNodeChannelValues(n, start >= 0 && (size_t)start < data.size() ? &data[start] : zero);
    }
    std::vector<Call> solid, transparent;
    MatrixPreview preview(is3d);
    m->DisplayModelOnWindow(&preview, &preview.mctx, preview.solid.get(), preview.transparent.get(), is3d);
    preview.mctx.out = &solid;
    preview.solid->runSteps(&preview.mctx);
    preview.mctx.out = &transparent;
    preview.transparent->runSteps(&preview.mctx);
    return "{\"solid\": " + CallsJson(solid) + ", \"transparent\": " + CallsJson(transparent) + "}";
}

} // namespace

int main(int argc, char** argv) {
    if (argc != 4 && argc != 6) {
        fprintf(stderr,
                "usage: %s <xlights_rgbeffects.xml> <xLights commit> <layout sha256> "
                "[<networks sha256> <show folder>]\n",
                argv[0]);
        return 2;
    }
    const std::string networksSha = argc == 6 ? argv[4] : "";
    // xLights logs through spdlog's default logger, which writes to stdout
    // (stdout is the JSON), and through named loggers it expects the app to
    // register: loading an Ethernet controller pings it on a thread that logs
    // to "curl", and a missing logger is a null pointer there. All go to stderr.
    spdlog::set_default_logger(spdlog::stderr_logger_mt("oracle"));
    for (const char* name : { "curl", "job", "opengl", "render", "work" }) {
        spdlog::stderr_logger_mt(name);
    }
    FileUtils::SetResourcesDir(XLIGHTS_RESOURCES);
    pugi::xml_document doc;
    if (!doc.load_file(argv[1])) {
        fprintf(stderr, "cannot read %s\n", argv[1]);
        return 1;
    }
    pugi::xml_node root = doc.child("xrgb");
    const bool is3d = std::string(root.child("settings").child("LayoutMode3D").attribute("value").as_string("0")) == "1";

    std::map<std::string, std::string> displayAs;
    for (pugi::xml_node e : root.child("models").children("model")) {
        displayAs[e.attribute("name").as_string()] = e.attribute("DisplayAs").as_string();
    }

    OutputManager om;
    if (argc == 6 && !om.Load(argv[5])) {
        fprintf(stderr, "cannot load the xlights_networks.xml in %s\n", argv[5]);
        return 1;
    }
    ModelManager mm(&om);
    mm.LoadModels(root.child("models"), 1000, 1000);

    // <oracleFrames>: the channel data of each frame drawn for the DMX models.
    std::vector<std::vector<unsigned char>> frames;
    for (pugi::xml_node f : root.child("oracleFrames").children("frame")) {
        std::vector<unsigned char> data(1 << 16, 0);
        for (pugi::xml_node set : f.children("set")) {
            size_t ch = (size_t)set.attribute("ch").as_int(1) - 1;
            std::string values = set.attribute("values").as_string();
            size_t pos = 0;
            while (pos <= values.size() && ch < data.size()) {
                size_t comma = values.find(',', pos);
                std::string v = values.substr(pos, comma == std::string::npos ? std::string::npos : comma - pos);
                data[ch++] = (unsigned char)std::stoi(v);
                if (comma == std::string::npos) break;
                pos = comma + 1;
            }
        }
        frames.push_back(std::move(data));
    }

    std::set<std::string> loaded;
    std::string out = "{\n  \"xlightsCommit\": " + Json(argv[2]) + ",\n  \"layoutSha256\": " + Json(argv[3]) +
                      ",\n  \"networksSha256\": " + Json(networksSha) + ",\n  \"is3d\": " + (is3d ? "true" : "false") +
                      ",\n  \"models\": [";
    bool firstModel = true;
    for (const auto& [name, m] : mm) {
        if (m == nullptr || m->GetDisplayAs() == DisplayAsType::ModelGroup) continue;
        loaded.insert(name);
        ModelScreenLocation& loc = m->GetModelScreenLocation();
        loc.PrepareToDraw(is3d, false);
        const auto* boxed = dynamic_cast<const BoxedScreenLocation*>(&loc);
        const glm::mat4 mv = boxed != nullptr ? boxed->GetModelViewMatrix(is3d) : glm::mat4(1.0f);

        out += firstModel ? "\n" : ",\n";
        firstModel = false;
        out += "    {\"name\": " + Json(name) + ", \"displayAs\": " + Json(displayAs[name]) +
               ", \"type\": " + Json(m->GetDisplayAsString()) +
               ", \"active\": " + (m->IsActive() ? "true" : "false") +
               ", \"startChannel\": " + std::to_string(m->GetFirstChannel()) + ", \"nodes\": [";
        for (uint32_t n = 0; n < m->GetNodeCount(); ++n) {
            const auto* node = m->GetNode(n);
            out += n == 0 ? "\n" : ",\n";
            out += "      {\"ch\": " + std::to_string(m->NodeStartChannel(n)) + ", \"coords\": [";
            for (size_t c = 0; c < node->Coords.size(); ++c) {
                const auto& co = node->Coords[c];
                float x = co.screenX, y = co.screenY, z = co.screenZ;
                if (boxed != nullptr) {
                    const glm::vec4 v = mv * glm::vec4(x, y, z, 1.0f);
                    x = v.x;
                    y = v.y;
                    z = v.z;
                } else {
                    loc.TranslatePoint(x, y, z);
                }
                if (!is3d) z = 0.0f;
                out += (c == 0 ? "[" : ", [") + Num(x) + ", " + Num(y) + ", " + Num(z) + ", " +
                       std::to_string(co.bufX) + ", " + std::to_string(co.bufY) + "]";
            }
            out += "]}";
        }
        out += m->GetNodeCount() == 0 ? "]" : "\n    ]";
        if (m->IsDMXModel() && !frames.empty()) {
            DrawJson(m, std::vector<unsigned char>(1 << 16, 0), is3d);
            out += ", \"draws\": [";
            for (size_t f = 0; f < frames.size(); ++f) {
                out += (f == 0 ? "\n      " : ",\n      ") + DrawJson(m, frames[f], is3d);
            }
            out += "]";
        }
        out += "}";
    }
    out += "\n  ],\n  \"notLoaded\": [";
    bool firstMissing = true;
    for (const auto& [name, type] : displayAs) {
        if (loaded.count(name) != 0 || type == "ModelGroup") continue;
        out += (firstMissing ? "" : ", ") + Json(name);
        firstMissing = false;
    }
    out += "]\n}\n";
    fputs(out.c_str(), stdout);
    return 0;
}
